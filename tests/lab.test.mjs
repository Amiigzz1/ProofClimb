import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runLab } from '../skills/proofclimb/scripts/lab.mjs'
import { replaceSource } from '../skills/proofclimb/scripts/lab-mutants.mjs'
import passing from '../examples/lab/passing.mjs'

const pathFor = name => fileURLToPath(new URL(name, import.meta.url))
const cli = pathFor('../skills/proofclimb/scripts/lab.mjs')
const library = pathFor('../examples/lab/library.mjs')
const historical = () => () => ({ ids: [1, 2], count: 2 })
const spec = { actions: ['read', 'reload'], runs: 0, examples: [['read', 'reload']],
  baseline: historical, candidate: historical }
function invoke(exitCode, ...args) {
  const child = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })
  assert.equal(child.status, exitCode, child.stdout + child.stderr)
  assert.equal(child.stderr, '')
  return JSON.parse(child.stdout)
}
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hc lab fixture '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return (name, body) => {
    const file = join(root, name)
    writeFileSync(file, body)
    return file
  }
}

test('the same seed drives the same paths, outcomes and real source mutations without editing the original', async () => {
  const original = readFileSync(library)
  const first = await runLab(passing)
  assert.equal(first.decision, 'pass')
  assert.ok(first.scenarios > 1)
  assert.ok(first.transitions > first.scenarios)
  assert.equal(first.mutations.killed, 3)
  assert.equal(first.mutations.score, 1)
  assert.deepEqual(first.mutations.results.map(m => m.field), ['receipt', 'reminders', 'reminders'])
  const cliResult = invoke(0, pathFor('../examples/lab/passing.mjs'), '--seed', '24')
  assert.deepEqual(cliResult, first)
  const alternate = await runLab(passing, { seed: 13 })
  assert.notEqual(alternate.corpusHash, first.corpusHash)
  assert.deepEqual(readFileSync(library), original)
})

test('the CLI shrinks to a valid triggering path and replays it directly or from the failure report', t => {
  const write = fixture(t)
  const file = pathFor('../examples/lab/broken.mjs')
  const report = invoke(1, file, '--runs', '0')
  assert.equal(report.mutations.skipped, 3)
  assert.deepEqual(report.counterexample.path, ['lend', 'move', 'notify'])
  assert.equal(report.counterexample.field, 'reminders')
  for (const replay of [report, report.counterexample.path]) {
    const result = invoke(1, file, '--replay', write('replay.json', JSON.stringify(replay)))
    assert.equal(result.scenarios, 1)
    assert.equal(result.scope, 'replay')
    assert.deepEqual(result.failures[0], { ...report.failures[0], path: report.counterexample.path })
  }
  invoke(2, file, '--replay', write('bad.json', '["return"]'))
})

test('identical totals cannot conceal different identifiers and removed fields', async () => {
  const result = await runLab({ ...spec, candidate: () => () => ({ ids: [2, 3], count: 2, extra: 10 }) })
  assert.equal(result.decision, 'fail')
  assert.deepEqual(new Set(result.differences.map(row => row.field)), new Set(['ids', 'extra']))
  const absent = await runLab({ ...spec, candidate: () => () => ({ count: 2 }) })
  assert.equal(absent.differences[0].observedHash, null)
})

test('explicit exceptions bind exact prefixes, fields, baseline and candidate values', async () => {
  const candidate = () => a => ({ ids: a === 'read' ? [2, 1] : [1, 2], count: 2 })
  const target = { path: ['read'], field: 'ids', from: [1, 2], to: [2, 1] }
  const accepted = { ...spec, candidate, expected: [target] }
  assert.equal((await runLab(accepted)).decision, 'pass')
  assert.equal((await runLab({ ...accepted, candidate: historical })).failures[0].kind, 'unmet')
  assert.equal((await runLab({ ...accepted, expected: [{ ...target, from: [9] }] })).decision, 'pending')
  const changedElsewhere = await runLab({ ...accepted, examples: [['reload', 'read']] })
  assert.equal(changedElsewhere.decision, 'fail')
  assert.deepEqual(changedElsewhere.differences[0].path, ['reload', 'read'])
})

test('independent properties catch shared bugs, whereas missing original controls block comparison', async () => {
  const check = ({ after }) => after.ids.length === 0
  const shared = await runLab({ ...spec, properties: { empty: check } })
  assert.equal(shared.decision, 'fail')
  assert.deepEqual(shared.differences, [])
  assert.equal(shared.counterexample.field, 'empty')
  let called = false
  const invalid = await runLab({ ...spec, controls: { empty: check }, mutants: { unused: () => { called = true } } })
  assert.equal(invalid.decision, 'pending')
  assert.equal(invalid.control, 'empty')
  assert.equal(called, false)
})

test('survivors fail the suite, invalid mutants cannot inflate the score or pass a clean suite', async () => {
  const fault = () => () => ({ ids: [], count: 0 })
  const invalid = replaceSource(library, 'missing code', 'change')
  const mutants = { fault, survivor: historical, invalid }
  const result = await runLab({ ...spec, mutants })
  assert.equal(result.decision, 'fail')
  assert.equal(result.mutations.score, 0.5)
  assert.deepEqual(result.mutations.results.map(m => m.status), ['killed', 'survived', 'invalid'])
  const incomplete = await runLab({ ...spec, mutants: { fault, invalid } })
  assert.equal(incomplete.decision, 'pending')
  assert.equal(incomplete.mutations.invalid, 1)
  const ambiguous = replaceSource(library, 'desk', 'east')
  const syntax = replaceSource(library, 'let issuer = null', '???')
  const bad = await runLab({ ...spec, mutants: { ambiguous, syntax } })
  assert.equal(bad.mutations.invalid, 2)
  assert.equal(bad.mutations.score, null)
})

test('fresh paths, stable checks and lossless observations are required', async () => {
  let count = 0
  for (const update of [
    { baseline: () => () => ({ count: ++count }) },
    { candidate: () => () => ({ count: NaN }) },
    { candidate: () => () => ({ ids: new Date() }) },
    { candidate: () => () => ({}) },
    { properties: { valid: () => ++count % 2 === 0 } },
    { controls: { valid: () => null } },
    { enabled: () => ['typo'] },
    { enabled: () => [] },
    { actions: ['read', 'read'] }, { runs: -1 }, { steps: 0 }, { seed: Infinity },
    { typo: true }
  ]) assert.equal((await runLab({ ...spec, ...update })).decision, 'pending')
})

test('stateful generation respects preconditions, and reused objects are snapshotted before the next step', async () => {
  const updates = []
  const machine = () => {
    const state = { active: false, events: [] }
    return async action => {
      assert.equal(action, state.active ? 'finish' : 'start')
      state.active = !state.active
      state.events.push(action)
      updates.push(action)
      return state
    }
  }
  const result = await runLab({
    actions: ['start', 'finish'], enabled: path => [path.length % 2 ? 'finish' : 'start'],
    baseline: machine, candidate: machine, properties: { history: ({ path, after }) => after.events.length === path.length }
  })
  assert.equal(result.decision, 'pass')
  assert.ok(updates.length > 4)
})

test('CLI runs only explicit adapters in a separate temporary working directory and omits error payloads', t => {
  const write = fixture(t)
  const file = write('trusted.mjs', `import { writeFileSync } from 'node:fs'
    writeFileSync('created-here.txt', 'temporary only')
    const baseline = () => () => ({done:true})
    export default { actions:['step'], baseline, candidate:baseline }`)
  assert.equal(invoke(0, file).decision, 'pass')
  assert.equal(existsSync(join(process.cwd(), 'created-here.txt')), false)
  assert.deepEqual(readdirSync(join(file, '..')), ['trusted.mjs'])
  const broken = write('broken.mjs', "throw new Error('PRIVATE_DETAIL')")
  assert.doesNotMatch(JSON.stringify(invoke(2, broken)), /PRIVATE_DETAIL/)
  for (const args of [['--runs', '-1'], ['--seed', '1', '--seed', '2'], ['--steps'], ['--other', '1']])
    assert.equal(invoke(2, file, ...args).decision, 'pending')
})
