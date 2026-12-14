import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { fingerprint } from '../skills/proofclimb/scripts/panel.mjs'
import { run } from '../skills/proofclimb/scripts/run.mjs'
import { trace } from '../skills/proofclimb/scripts/trace.mjs'

const script = fileURLToPath(new URL('../skills/proofclimb/scripts/trace.mjs', import.meta.url))
const save = (file, value) => writeFileSync(file, JSON.stringify(value))
const proof = { persists: 'state', editable: 'execution' }
const plan = { objective: 'Save draft edits', goals: ['persists'], guards: ['editable'], budget: 3, proof }
const ui = { check: 'persists', layer: 'ui', result: true, file: 'toast.json' }
const state = (result, file = 'db/read.json') => ({ check: 'persists', layer: 'state', result, file })
const edit = { check: 'editable', layer: 'execution', result: true, file: 'edit.json' }

function setup(t, contract = plan) {
  const root = mkdtempSync(join(tmpdir(), 'proofclimb-trace-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'traces'))
  save(join(root, 'plan.json'), contract)
  const ledger = id => join(root, 'traces', id + '.json')
  function prepare(id, observations, checks) {
    const dir = join(root, id)
    mkdirSync(join(dir, 'db'), { recursive: true })
    for (const item of observations) save(join(dir, item.file), { result: item.result })
    if (checks) save(join(dir, 'checks.json'), checks)
    save(ledger(id), { revision: 'r' + id, observations })
  }
  function pending(id, reason) {
    const before = fingerprint(root)
    const result = record(id)
    assert.equal(result.decision, 'pending')
    assert.equal(result.recorded, false)
    if (reason) assert.match(result.reason, reason)
    assert.equal(fingerprint(root), before)
  }
  const report = id => trace(root, id, 'r' + id, contract.proof)
  const record = id => run('record', root, id, id === '0' ? '-' : '0', 'r' + id)
  return { root, prepare, ledger, pending, report, record }
}

test('a save toast and a green checks.json cannot establish persistence', t => {
  const { root, prepare, pending, report, record } = setup(t)
  const green = { persists: true, editable: true }
  prepare('0', [ui, edit], green)
  const missing = report('0')
  assert.equal(missing.complete, false)
  assert.deepEqual(missing.checks, { persists: null, editable: true })
  assert.deepEqual(missing.claims[0], { check: 'persists', required: 'state', state: 'missing',
    result: null, observed: ['ui'], files: [] })
  pending('0', /persists.*state.*missing/)
  prepare('0', [ui, state(false), edit], green)
  pending('0', /checks.json disagrees/)
  prepare('0', [ui, state(false), edit], { ...green, persists: false })
  assert.equal(record('0').decision, 'baseline')
  prepare('1', [ui, edit], green)
  pending('1', /missing/)
  const status = run('status', root)
  assert.equal(status.next, 1)
  assert.equal(status.remaining, plan.budget)
})

test('confirmed state decides fail and pass without a checks.json summary', t => {
  const { root, prepare, report, record } = setup(t)
  prepare('0', [state(false), edit])
  assert.equal(record('0').decision, 'baseline')
  prepare('1', [ui, state(false), edit])
  const failed = report('1')
  assert.equal(failed.complete, true)
  assert.equal(failed.claims[0].state, 'fail')
  assert.deepEqual(failed.claims[0].files, ['db/read.json'])
  const loss = record('1')
  assert.equal(loss.decision, 'reject')
  assert.deepEqual(loss.failedGoals, ['persists'])
  assert.equal(loss.kept, '0')
  prepare('2', [state(true), edit])
  const win = record('2')
  assert.equal(win.decision, 'keep')
  assert.equal(win.phase, 'complete')
  assert.equal(win.trace, report('2').digest)
  assert.equal(run('status', root).kept, '2')
})

test('contradictory or inconclusive observations at the required layer stay pending', t => {
  const { prepare, pending, report } = setup(t)
  for (const [value, expected] of [[false, 'conflict'], [null, 'inconclusive']]) {
    prepare('0', [state(true), state(value, 'db/retry.json'), edit])
    const result = report('0')
    assert.equal(result.complete, false)
    assert.equal(result.checks.persists, null)
    assert.equal(result.claims[0].state, expected)
    pending('0', new RegExp(expected))
  }
})

test('plans must declare valid layers for exactly the goals and guards', t => {
  for (const invalid of [null, {}, { persists: 'state' }, { ...proof, typo: 'ui' },
    { ...proof, editable: 'unknown' }]) {
    const { root } = setup(t, { ...plan, proof: invalid })
    assert.equal(run('status', root).decision, 'pending')
  }
})

test('simulation can support a diagnosis but cannot stand in for the actual operation', t => {
  const { prepare, report, pending } = setup(t)
  prepare('0', [state(false), { ...edit, layer: 'model' }])
  assert.equal(report('0').checks.editable, null)
  pending('0', /execution/)
  const invalid = setup(t, { ...plan, proof: { ...proof, editable: 'model' } })
  assert.equal(run('status', invalid.root).decision, 'pending')
})

test('invalid observations, malformed ledgers and stale revisions cannot be recorded', t => {
  const { prepare, ledger, pending } = setup(t)
  prepare('0', [state(true), edit])
  for (const row of [null, state('true'), { ...edit, check: 'other' }, { ...edit, layer: 'other' }]) {
    save(ledger('0'), { revision: 'r0', observations: [state(true), edit, row] })
    pending('0', /Invalid observation/)
  }
  save(ledger('0'), { revision: 'old', observations: [state(true), edit] })
  pending('0', /revision/)
  save(ledger('0'), { revision: 'r0', observations: {} })
  pending('0', /observations array/)
  writeFileSync(ledger('0'), '{')
  pending('0')
})

test('observation paths must name nonempty files within the packet and exclude checks.json', t => {
  const { root, prepare, ledger, pending } = setup(t)
  prepare('0', [state(true), edit], { persists: true, editable: true })
  writeFileSync(join(root, '0', 'empty.txt'), '')
  for (const file of ['../plan.json', '/plan.json', 'C:/plan.json', 'db\\read.json', './edit.json',
    'db/../edit.json', 'db//read.json', 'checks.json', 'db', 'empty.txt', 'missing.json', null]) {
    save(ledger('0'), { revision: 'r0', observations: [state(true, file), edit] })
    pending('0')
  }
})

test('replay detects edits to either the private ledger or evidence even with the same verdict', t => {
  const { root, prepare, ledger, record } = setup(t)
  prepare('0', [ui, state(false), edit])
  assert.equal(record('0').decision, 'baseline')
  const status = () => run('status', root).decision
  save(ledger('0'), { revision: 'r0', observations: [{ ...ui, result: false }, state(false), edit] })
  assert.equal(status(), 'pending')
  prepare('0', [ui, state(false), edit])
  assert.equal(status(), 'status')
  save(join(root, '0', 'db', 'read.json'), { result: false, extra: 'changed' })
  assert.equal(status(), 'pending')
})

test('standalone review uses only the proof contract, prints JSON and never writes a log', t => {
  const { root, prepare } = setup(t, { proof })
  prepare('partial', [ui, edit])
  prepare('failed', [state(false), edit])
  prepare('passed', [state(true), edit])
  const before = fingerprint(root)
  function review(id, code, revision = 'r' + id) {
    const result = spawnSync(process.execPath, [script, root, id, revision], { encoding: 'utf8' })
    assert.equal(result.status, code, result.stdout + result.stderr)
    return JSON.parse(result.stdout)
  }
  assert.equal(review('partial', 2).checks.persists, null)
  assert.equal(review('failed', 1).checks.persists, false)
  assert.equal(review('passed', 0).checks.persists, true)
  assert.match(review('passed', 2, 'stale').reason, /revision/)
  assert.equal(fingerprint(root), before)
})
