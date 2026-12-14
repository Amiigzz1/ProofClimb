import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { plan } from '../skills/proofclimb/scripts/plan.mjs'

const cli = fileURLToPath(new URL('../skills/proofclimb/scripts/plan.mjs', import.meta.url))
const discover = { id: 'find', kind: 'discover', accept: 'A fresh read shows the old title' }
const edit = { id: 'save', kind: 'implement', accept: 'The save handler writes the title', writes: ['src/save.ts'] }
const verify = { id: 'check', kind: 'verify', accept: 'The new title survives reopening', after: ['save'] }

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'proofclimb-plan-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const save = (file, data) => writeFileSync(join(root, file), typeof data === 'string' ? data : JSON.stringify(data))
  function assess(...tasks) {
    save('tasks.json', { tasks })
    return plan(root)
  }
  return { root, save, assess }
}

test('discovery can proceed while another branch awaits a decision', t => {
  const { assess } = fixture(t)
  const outcome = assess(verify, { ...edit, after: ['find'] }, discover,
    { ...edit, id: 'format', decisions: ['Allow newlines?'] })
  assert.deepEqual(outcome.order, ['find', 'save', 'check', 'format'])
  assert.deepEqual(outcome.ready, ['find'])
  assert.deepEqual(outcome.blocked, ['save', 'check', 'format'])
  assert.match(outcome.tasks[3].reasons[0], /Allow newlines/)
  assert.deepEqual(outcome.done, [])
  assert.equal(outcome.complete, false)
})

test('batches separate readers, overlapping writers and unknown write scopes', t => {
  const { assess } = fixture(t)
  const job = (id, ...writes) => ({ ...edit, id, writes })
  const result = assess(discover, { ...discover, id: 'inspect' }, edit, job('api', 'api'),
    job('other', 'src/save.ts'), job('parent', 'SRC'), job('child', 'api/test'), job('unknown'))
  assert.deepEqual(result.batches, [['find', 'inspect'], ['save', 'api'], ['other', 'child'], ['parent'], ['unknown']])
})

test('bad graphs and ambiguous or unsafe declarations fail before scheduling', t => {
  const { assess } = fixture(t)
  assert.throws(() => assess(), /at least one/)
  assert.throws(() => assess(edit, edit), /Duplicate/)
  assert.throws(() => assess(verify), /Unknown dependency/)
  assert.throws(() => assess({ ...edit, after: ['check'] }, verify), /cycle/)
  for (const override of [{ id: '../bad' }, { kind: 'fix' }, { accept: 'TBD' }, { accept: '' },
    { done: true }, { writes: ['../project'] }, { writes: ['src/*'] }, { evidence: ['C:/out'] },
    { evidence: [] }, { expires: '2025-02-30T00:00:00Z' }, { decisions: false },
    { trace: { id: '0', revision: 'a', expect: { persisted: 'false' } } }]) {
    assert.throws(() => assess({ ...edit, ...override }))
  }
  assert.throws(() => assess({ ...discover, writes: ['save.ts'] }), /implement/)
})

test('missing, empty, linked and expired evidence blocks only affected work', t => {
  const { assess, save, root } = fixture(t)
  save('result.txt', 'read old title')
  save('empty', '')
  mkdirSync(join(root, 'dir'))
  save('dir/log', 'observed')
  symlinkSync(join(root, 'dir'), join(root, 'alias'), 'junction')
  for (const path of ['absent', 'empty', 'dir', 'alias/log']) {
    const result = assess({ ...discover, evidence: ['result.txt', path] }, edit)
    assert.deepEqual(result.ready, ['save'])
    assert.deepEqual(result.blocked, ['find'])
    assert.match(result.tasks[0].reasons[0], /Evidence/)
  }
  const result = assess({ ...edit, evidence: ['result.txt'], expires: '2000-01-01T00:00:00Z' }, verify)
  assert.deepEqual(result.blocked, ['save', 'check'])
  assert.match(result.tasks[0].reasons[0], /Expired/)
  assert.match(result.tasks[1].reasons[0], /Waiting for save/)
})

test('simple file evidence and a saved basis detect changed prerequisites across resumes', t => {
  const { assess, save } = fixture(t)
  save('patch', 'save title')
  save('readback', 'new title')
  const saved = { ...edit, evidence: ['patch'] }
  const check = { ...verify, evidence: ['readback'] }
  const basis = assess(saved, verify).tasks[1].basis
  assert.match(basis, /^[0-9a-f]{64}$/)
  assert.match(assess(saved, check).tasks[1].reasons[0], /Missing basis/)
  const checked = { ...check, basis }
  assert.equal(assess(saved, checked).complete, true)
  assert.deepEqual(assess(saved, { ...checked, after: [] }).blocked, ['check'])
  assert.deepEqual(assess({ ...saved, accept: 'Also saves the body' }, checked).blocked, ['check'])
  save('patch', 'different patch')
  const stale = assess(saved, checked)
  assert.match(stale.tasks[1].reasons[0], /changed/)
  assert.notEqual(stale.tasks[1].basis, basis)
  assert.equal(stale.complete, false)
})

test('trace expectations distinguish a confirmed reproduction from missing or conflicting evidence', t => {
  const { root, save, assess } = fixture(t)
  for (const dir of ['0', 'traces']) mkdirSync(join(root, dir))
  const found = { ...discover, trace: { id: '0', revision: 'base', expect: { persisted: false } } }
  assert.deepEqual(assess(found, edit).ready, ['save'])
  save('plan.json', { proof: { persisted: 'state', other: 'execution' } })
  save('0/result', 'old title')
  const row = { check: 'persisted', layer: 'state', result: false, file: 'result' }
  const record = (...observations) => save('traces/0.json', { revision: 'base', observations })
  for (const observations of [[], [{ ...row, layer: 'ui' }], [{ ...row, result: null }],
    [{ ...row, result: true }], [row, { ...row, result: true }]]) {
    record(...observations)
    assert.deepEqual(assess(found).blocked, ['find'])
  }
  record(row)
  assert.deepEqual(assess(found).done, ['find'])
  for (const change of [{ revision: 'different' }, { expect: { missing: false } }, { expect: { persisted: true } }]) {
    assert.deepEqual(assess({ ...found, trace: { ...found.trace, ...change } }).blocked, ['find'])
  }
  const dependent = { ...edit, after: ['find'] }
  const basis = assess(found, dependent).tasks[1].basis
  save('0/result', 'different read')
  assert.notEqual(assess(found, dependent).tasks[1].basis, basis)
})

test('the CLI renders JSON or Markdown without modifying the run and reports invalid input', t => {
  const { root, save } = fixture(t)
  const run = (...args) => spawnSync(process.execPath, [cli, root, ...args], { encoding: 'utf8' })
  save('tasks.json', { tasks: [edit, verify] })
  const report = run()
  assert.equal(report.status, 0)
  assert.deepEqual(JSON.parse(report.stdout).ready, ['save'])
  const markdown = run('--markdown')
  assert.equal(markdown.status, 0)
  assert.match(markdown.stdout, /Waiting for save/)
  assert.match(markdown.stdout, /Ready batches/)
  assert.deepEqual(readdirSync(root), ['tasks.json'])
  save('tasks.json', { tasks: [verify] })
  const bad = run()
  assert.equal(bad.status, 2)
  assert.match(JSON.parse(bad.stdout).reason, /Unknown dependency/)
})
