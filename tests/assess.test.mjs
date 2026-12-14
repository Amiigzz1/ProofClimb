import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { assess, judgeLab, validateLab } from '../skills/proofclimb/scripts/assess.mjs'
import { runLab } from '../skills/proofclimb/scripts/lab.mjs'
import { sourceSnapshot } from '../skills/proofclimb/scripts/run.mjs'

const cli = fileURLToPath(new URL('../skills/proofclimb/scripts/assess.mjs', import.meta.url))
const digest = input => createHash('sha256').update(input).digest('hex')
const code = `
  import { readFileSync } from 'node:fs'
  const baseline = () => () => ({ items: 1 })
  const candidate = () => () => ({ items: Number(readFileSync(new URL('./app/count', import.meta.url))) })
  export default { seed: 0, actions: ['count'], examples: [['count']], runs: 0,
    baseline, candidate, mutants: { offByOne: () => () => ({ items: 2 }) } }
`
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hc assess '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, 'app'), run = join(dir, 'run'), folder = join(run, '1')
  mkdirSync(root)
  mkdirSync(folder, { recursive: true })
  const source = join(root, 'count'), adapter = join(dir, 'reviewed & local.mjs')
  writeFileSync(adapter, code)
  writeFileSync(source, '0')
  const snapshot = () => sourceSnapshot(root, ['count', 'future'])
  const scope = { identity: digest(realpathSync(root)), ...snapshot() }
  writeFileSync(join(run, 'scope.json'), JSON.stringify(scope))
  writeFileSync(source, '1')
  const save = data => writeFileSync(join(folder, 'lab.json'), '\uFEFF' + JSON.stringify(data))
  const invoke = (status, ...args) => {
    const result = spawnSync(process.execPath, [cli, root, run, adapter, ...args], { encoding: 'utf8', windowsHide: true })
    assert.equal(result.status, status, result.stdout + result.stderr)
    assert.equal(result.stderr, '')
    return JSON.parse(result.stdout)
  }
  return { root, run, folder, adapter, source, save, invoke, revision: snapshot().revision }
}
const plan = { seed: 0, corpusHash: digest(JSON.stringify([['count']])), mutants: ['offByOne'] }

test('assess binds the live revision and trusted adapter, judgeLab reads only the saved report', t => {
  const { folder, adapter, source, save, invoke, revision } = fixture(t)
  const saved = invoke(0)
  assert.equal(saved.revision, revision)
  assert.equal(saved.adapterHash, digest(readFileSync(adapter)))
  assert.equal(saved.lab.corpusHash, plan.corpusHash)
  assert.deepEqual(readdirSync(folder), [])
  assert.throws(() => judgeLab(folder, revision, plan), /lab.json/)
  save(saved)
  writeFileSync(adapter, "throw new Error('do not execute')")
  writeFileSync(source, '9')
  const summary = judgeLab(folder, revision, { ...plan, adapterHash: saved.adapterHash })
  assert.equal(summary.decision, 'pass')
  assert.equal(summary.killed, 1)
  assert.equal(summary.scenarios, 1)
  assert.equal(summary.observationHash, saved.lab.observationHash)
  assert.deepEqual(judgeLab(folder, revision, plan), summary)
  assert.throws(() => judgeLab(folder, digest('other'), plan), /revision/)
  assert.throws(() => judgeLab(folder, revision, { ...plan, adapterHash: digest('other') }), /adapter/)
  assert.throws(() => judgeLab(folder, revision, { ...plan, mutants: ['other'] }), /Missing required/)
})

test('confirmed differences skip mutation testing, survivors fail and invalid trials stay pending', async t => {
  const { folder, source, save, invoke } = fixture(t)
  writeFileSync(source, '2')
  const saved = invoke(1)
  save(saved)
  const judge = () => judgeLab(folder, saved.revision, plan)
  assert.equal(judge().decision, 'fail')
  assert.equal(judge().skipped, 1)
  const baseline = () => () => ({ items: 1 })
  const spec = { seed: 0, actions: ['count'], runs: 0, examples: [['count']], baseline, candidate: baseline }
  const mutants = { offByOne: baseline }
  save({ ...saved, lab: await runLab({ ...spec, mutants }) })
  assert.equal(judge().decision, 'fail')
  assert.equal(judge().survived, 1)
  const mixed = await runLab({ ...spec, mutants: { ...mutants, invalid: () => null } })
  assert.equal(mixed.decision, 'fail')
  save({ ...saved, lab: mixed })
  assert.throws(judge, /Invalid/)
})

test('the saved verdict supports suites without mutants and the lab’s truncated failure lists', async t => {
  const { folder, revision, save } = fixture(t)
  const baseline = () => () => ({ items: 0 })
  const spec = { seed: 0, actions: ['count'], runs: 0, examples: [['count']], baseline }
  const judge = () => judgeLab(folder, revision, { ...plan, mutants: [] })
  const store = async candidate => save({ revision, adapterHash: digest(code), lab: await runLab({ ...spec, candidate }) })
  await store(baseline)
  assert.equal(judge().decision, 'pass')
  const extra = Object.fromEntries(Array.from({ length: 55 }, (_, i) => ['extra' + i, i]))
  await store(() => () => ({ items: -0, ...extra }))
  assert.equal(judge().failureCount, 56)
})

test('pending, replayed, mismatched, empty and inconsistent results cannot decide a candidate', async t => {
  const { root, run, adapter, folder, save, revision, invoke } = fixture(t)
  const saved = await assess(root, run, adapter)
  const judge = () => judgeLab(folder, revision, plan)
  const m = saved.lab.mutations
  for (const update of [
    { scope: 'replay' }, { decision: 'pending' }, { decision: 'fail' }, { seed: 1 },
    { corpusHash: digest('wrong') }, { scenarios: 0 }, { transitions: 0 }, { observationHash: null },
    { failureCount: 1 }, { differences: [{}] }, { mutations: { ...m, score: 0 } },
    { mutations: { ...m, results: [] } }, { mutations: { ...m, invalid: 1 } },
    { mutations: { ...m, killed: 2, results: [...m.results, ...m.results] } }
  ]) {
    save({ ...saved, lab: { ...saved.lab, ...update } })
    assert.throws(judge)
  }
  writeFileSync(adapter, "throw new Error('PRIVATE')")
  const pending = invoke(2)
  assert.equal(pending.lab.decision, 'pending')
  assert.doesNotMatch(JSON.stringify(pending), /PRIVATE/)
  save(pending)
  assert.throws(judge, /pending/)
})

test('wrong checkout, unsafe paths, unexpected arguments and drift cannot certify a revision', async t => {
  const { root, run, adapter, source, invoke } = fixture(t)
  const other = join(run, '..', 'copy')
  mkdirSync(other)
  writeFileSync(join(other, 'count'), '1')
  await assert.rejects(assess(other, run, adapter), /checkout/)
  await assert.rejects(assess(root, root, adapter), /outside/)
  assert.equal(invoke(2, '--replay').decision, 'pending')
  const scopeFile = join(run, 'scope.json')
  const scope = JSON.parse(readFileSync(scopeFile, 'utf8'))
  const changed = JSON.stringify({ ...scope, revision: digest('changed') })
  for (const [file, body] of [[source, '2'], [adapter, '// updated'], [scopeFile, changed]]) {
    writeFileSync(adapter, code + `\nimport { writeFileSync } from 'node:fs'
      writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(body)})`)
    await assert.rejects(assess(root, run, adapter), /changed during assessment/)
  }
})

test('validateLab requires a pinned corpus, bounded seed and explicit distinct mutant names', () => {
  validateLab({ ...plan, seed: 0xffffffff, mutants: [] })
  for (const update of [
    { seed: -1 }, { seed: 2 ** 32 }, { seed: 1.2 }, { seed: '0' }, { corpusHash: 'short' },
    { adapterHash: null }, { runs: 12 }, { mutants: undefined }, { mutants: ['x', 'x'] },
    { mutants: ['bad '] }, { mutants: [''] }, { mutants: Array.from({ length: 65 }, (_, i) => String(i)) }
  ]) assert.throws(() => validateLab({ ...plan, ...update }))
})
