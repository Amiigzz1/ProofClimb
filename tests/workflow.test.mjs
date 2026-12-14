import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inventory } from '../skills/proofclimb/scripts/tools.mjs'
import { run, sourceSnapshot } from '../skills/proofclimb/scripts/run.mjs'
import { plan } from '../skills/proofclimb/scripts/plan.mjs'

const cli = fileURLToPath(new URL('../skills/proofclimb/scripts/hc.mjs', import.meta.url))
const read = path => JSON.parse(readFileSync(path, 'utf8'))
const put = (path, value) => writeFileSync(path, JSON.stringify(value))
function hc(code, ...args) {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })
  assert.equal(result.status, code, result.stdout + result.stderr)
  return JSON.parse(result.stdout)
}

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'proofclimb project '))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = join(base, 'تجربة')
  const dir = join(base, 'private records')
  mkdirSync(join(root, 'src'), { recursive: true })
  writeFileSync(join(root, 'src/rule.js'), 'export const title = "original"\n')
  writeFileSync(join(root, 'src/edit.js'), 'import { title } from "./rule.js"\n')
  put(join(root, 'package.json'), { scripts: { test: 'DO_NOT_EXECUTE', release: 'UNRELATED' } })
  const start = () => hc(0, 'start', root, dir, 'src/edit.js', 'src/rule.js', 'src/new.js')
  return { base, root, dir, start }
}

function baseline(t) {
  const context = fixture(t)
  const { root, dir, start } = context
  const { revision } = start()
  mkdirSync(join(dir, '0'))
  put(join(dir, '0/result.json'), { title: 'original', independent: 'untouched' })
  const proof = { edited: 'state', other: 'state' }
  put(join(dir, 'plan.json'), { objective: 'Persist title', goals: ['edited'], guards: ['other'], budget: 2, proof })
  const trace = { revision, observations: Object.keys(proof).map(check =>
    ({ check, layer: 'state', result: check === 'other', file: 'result.json' })) }
  put(join(dir, 'traces/0.json'), trace)
  const discover = { id: 'why', kind: 'discover', accept: 'Fresh read shows the old title',
    trace: { id: '0', revision, expect: { edited: false } } }
  const fix = { id: 'fix', kind: 'implement', after: ['why'], accept: 'Persist the new title', writes: ['src/rule.js'] }
  const save = () => put(join(dir, 'tasks.json'), { tasks: [discover, fix] })
  save()
  const record = () => run('record', dir, '0', '-', revision)
  const ready = (code = 2) => hc(code, 'ready', root, dir, 'fix')
  return { ...context, record, ready, save, fix, discover, revision, trace }
}

test('tool inventory uses nearest ecosystem locks, reports conflicts and only checks file presence', t => {
  const { root, base } = fixture(t)
  for (const sub of ['apps/a','apps/b','lib']) mkdirSync(join(root, sub), { recursive: true })
  for (const sub of ['apps/a','apps/b']) put(join(root, sub, 'package.json'), {})
  for (const path of ['pnpm-lock.yaml', 'apps/b/yarn.lock', 'apps/b/package-lock.json', 'uv.lock', 'lib/pyproject.toml'])
    writeFileSync(join(root, path), '')
  const sentinel = join(base, 'side-effect')
  const fake = join(base, process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm')
  writeFileSync(fake, process.platform === 'win32' ? 'echo hello > "' + sentinel + '"' : '#!/bin/sh\ntouch "' + sentinel + '"\n')
  chmodSync(fake, 0o755)
  const result = inventory(root, base)
  assert.equal(result.tools.pnpm, true)
  assert.equal(result.tools.python, false)
  assert.equal(existsSync(sentinel), false)
  assert.doesNotMatch(JSON.stringify(result), /DO_NOT_EXECUTE|UNRELATED|release/)
  const byDir = name => result.workspaces.find(x => x.directory === name)
  assert.deepEqual(byDir('.').scripts, ['test'])
  assert.equal(byDir('apps/a').manager, 'pnpm')
  assert.equal(byDir('lib').manager, 'uv')
  assert.equal(byDir('apps/b').manager, null)
  assert.match(byDir('apps/b').warning, /Conflicting/)
  assert.equal(hc(0, 'tools', root).workspaces.length, 4)
})

test('start stores only fingerprints and inventory outside the project and refuses overwrites or a different checkout', t => {
  const { root, dir, base, start } = fixture(t)
  hc(2, 'start', root, join(root, 'inside'), 'src/rule.js')
  const outside = join(base, 'alias')
  symlinkSync(root, outside, process.platform === 'win32' ? 'junction' : 'dir')
  hc(2, 'start', root, join(outside, 'inside'), 'src/rule.js')
  assert.equal(existsSync(join(root, 'inside')), false)
  hc(2, 'start', root, dir, '../unrelated.js')
  hc(2, 'start', root, dir, 'absent')
  assert.equal(existsSync(dir), false)
  const { revision } = start()
  const before = read(join(dir, 'scope.json'))
  assert.equal(before.revision, revision)
  assert.equal(before.files.length, 3)
  assert.doesNotMatch(JSON.stringify(before), /original|private records/)
  assert.deepEqual(readdirSync(root).sort(), ['package.json', 'src'])
  hc(2, 'start', root, dir, 'src/rule.js')
  assert.deepEqual(read(join(dir, 'scope.json')), before)
  const copy = join(base, 'copy')
  mkdirSync(copy)
  assert.match(hc(2, 'diff', copy, dir).reason, /checkout/)
})

test('diff reports selected additions, modifications and deletions without modifying the saved start', t => {
  const { root, dir, start } = fixture(t)
  const { revision } = start()
  assert.deepEqual(hc(0, 'diff', root, dir).changes, [])
  writeFileSync(join(root, 'src/new.js'), 'added')
  writeFileSync(join(root, 'src/edit.js'), 'changed')
  writeFileSync(join(root, 'src/unselected.js'), 'not measured')
  unlinkSync(join(root, 'src/rule.js'))
  const diff = hc(0, 'diff', root, dir)
  assert.equal(diff.revision, sourceSnapshot(root, diff.paths).revision)
  assert.equal(diff.baseline, revision)
  assert.notEqual(diff.revision, revision)
  assert.deepEqual(diff.changes, [{ file: 'src/edit.js', change: 'modified' }, { file: 'src/new.js', change: 'added' },
    { file: 'src/rule.js', change: 'removed' }])
  assert.equal(read(join(dir, 'scope.json')).revision, revision)
})

test('ready binds a named implementation to a recorded baseline and a completed discovery of the same failure', t => {
  const { record, ready, save, fix, discover, dir, revision } = baseline(t)
  assert.equal(ready().decision, 'pending')
  assert.equal(record().decision, 'baseline')
  const ok = ready(0)
  assert.equal(ok.revision, revision)
  assert.equal(ok.acceptance, fix.accept)
  assert.equal(ok.basis, plan(dir).tasks[1].basis)
  assert.deepEqual(ok.writes, fix.writes)
  fix.after = []
  save()
  assert.match(ready().reason, /discover/i)
  fix.after = ['why']
  discover.trace.expect = { other: true }
  save()
  assert.match(ready().reason, /goal|failure/i)
  discover.trace.expect = { edited: false }
  fix.decisions = ['Which title field is authoritative?']
  save()
  assert.match(ready().reason, /not ready/i)
  fix.decisions = []
  fix.writes = ['elsewhere.js']
  save()
  assert.match(ready().reason, /scope/i)
})

test('ready refuses independent changes in source, saved observations or task prerequisites', t => {
  const { root, dir, record, ready, save, discover } = baseline(t)
  assert.equal(record().decision, 'baseline')
  ready(0)
  const path = join(root, 'src/edit.js')
  const original = readFileSync(path)
  writeFileSync(path, 'different')
  assert.match(ready().reason, /differ/i)
  writeFileSync(path, original)
  discover.expires = '2000-01-01T00:00:00Z'
  save()
  assert.match(ready().reason, /not ready/i)
  delete discover.expires
  save()
  ready(0)
  put(join(dir, '0/result.json'), { title: 'different' })
  assert.match(ready().reason, /evidence/i)
})

test('ready stops when the experiment already reached the target', t => {
  const { record, ready, trace, dir } = baseline(t)
  trace.observations[0].result = true
  put(join(dir, 'traces/0.json'), trace)
  assert.equal(record().phase, 'complete')
  assert.match(ready().reason, /active/)
})

test('ready requires discovery for every missed goal in one coupled experiment', t => {
  const { dir, record, ready, discover, save, trace } = baseline(t)
  const contract = read(join(dir, 'plan.json'))
  contract.goals.push('exported')
  contract.proof.exported = 'artifact'
  put(join(dir, 'plan.json'), contract)
  trace.observations.push({ check: 'exported', layer: 'artifact', file: 'export.json', result: false })
  put(join(dir, '0/export.json'), { title: 'original' })
  put(join(dir, 'traces/0.json'), trace)
  assert.equal(record().decision, 'baseline')
  assert.match(ready().reason, /exported/)
  discover.trace.expect.exported = false
  save()
  ready(0)
})

test('scoped baselines fail early on missing proof or a different revision and bind the saved scope', t => {
  const { record, dir, ready } = baseline(t)
  const contract = join(dir, 'plan.json')
  const original = read(contract)
  put(contract, { ...original, proof: undefined })
  put(join(dir, '0/checks.json'), { edited: false, other: true })
  assert.match(record().reason, /proof/)
  put(contract, original)
  assert.match(run('record', dir, '0', '-', 'other').reason, /scope/)
  assert.equal(existsSync(join(dir, 'log')), false)
  assert.equal(record().decision, 'baseline')
  const scope = join(dir, 'scope.json')
  const changed = read(scope)
  changed.files[0].hash = null
  put(scope, changed)
  assert.match(ready().reason, /scope/)
})

test('a rejected candidate cannot unlock work even if one assertion passed and the checkout was restored', t => {
  const { dir, root, record, discover, fix } = baseline(t)
  assert.equal(record().decision, 'baseline')
  const next = { id: 'dependent', kind: 'implement', after: ['fix'], writes: ['src/edit.js'], accept: 'Show the saved title' }
  fix.basis = plan(dir).tasks[1].basis
  fix.evidence = ['diff.json']
  put(join(dir, 'diff.json'), { path: 'src/rule.js' })
  const save = () => put(join(dir, 'tasks.json'), { tasks: [discover, fix, next] })
  save()
  assert.deepEqual(plan(dir).ready, ['dependent'])
  const denied = () => hc(2, 'ready', root, dir, 'dependent').reason
  assert.match(denied(), /Prior implementation/)
  mkdirSync(join(dir, '1'))
  put(join(dir, '1/result.json'), { edited: true, other: false })
  put(join(dir, 'traces/1.json'), { revision: 'attempt', observations: ['edited', 'other'].map(check =>
    ({ check, layer: 'state', result: check === 'edited', file: 'result.json' })) })
  fix.trace = { id: '1', revision: 'attempt', expect: { edited: true } }
  save()
  assert.deepEqual(plan(dir).ready, ['dependent'])
  assert.match(denied(), /Prior implementation/)
  assert.equal(run('record', dir, '1', '0', 'attempt').decision, 'reject')
  assert.match(denied(), /Prior implementation/)
})

test('report distinguishes the kept verdict, the actual checkout, task evidence and declared writes', t => {
  const { record, root, dir, save, ready, fix, trace } = baseline(t)
  record()
  const initial = hc(2, 'report', root, dir)
  assert.deepEqual(initial.ready, ['fix'])
  fix.basis = ready(0).basis
  const owner = join(root, 'src/rule.js')
  writeFileSync(owner, 'new title')
  const { revision } = hc(0, 'diff', root, dir)
  mkdirSync(join(dir, '1'))
  put(join(dir, '1/result.json'), { title: 'revised', independent: 'untouched' })
  put(join(dir, 'traces/1.json'), { revision, observations: trace.observations.map(o => ({ ...o, result: true })) })
  assert.equal(run('record', dir, '1', '0', revision).decision, 'keep')
  assert.match(hc(2, 'report', root, dir).reasons.join(' '), /Unfinished tasks/)
  fix.trace = { id: '1', revision, expect: { edited: true } }
  save()
  const result = hc(0, 'report', root, dir)
  assert.deepEqual(result.claims.map(c => [c.role, c.before, c.after, c.keptFiles]),
    [['goal', false, true, ['1/result.json']], ['guard', true, true, ['1/result.json']]])
  put(join(dir,'coordination.json'),{requireReview:true,roles:['qa','reviewer']})
  put(join(dir,'graph.json'),hc(0,'graph',root,'src/rule.js'))
  assert.match(hc(2,'report',root,dir).reasons.join(' '),/Collect required reviews/)
  put(join(dir,'coordination.json'),{requireReview:false})
  assert.equal(hc(0,'report',root,dir).decision,'complete')
  put(join(dir,'relationships.json'),{decision:'pending',covered:75,required:75,questions:['Count both?']})
  assert.match(hc(2,'report',root,dir).reasons.join(' '),/policy questions/)
  writeFileSync(join(root, 'src/edit.js'), 'unrelated change')
  const changed = hc(2, 'report', root, dir)
  assert.match(changed.reasons.join(' '), /differ.*src\/edit.js/)
  assert.equal(changed.keptRevision, revision)
  assert.notEqual(changed.currentRevision, revision)
})

test('packet scaffolds only inconclusive observations bound to the current revision and preserves existing evidence', t => {
  const { root, dir, start } = fixture(t)
  const { revision } = start()
  put(join(dir, 'plan.json'), { objective: 'Reopen the updated file', goals: ['title'], guards: [],
    budget: 2, proof: { title: 'state' } })
  const file = join(root, 'src/rule.js')
  const original = readFileSync(file)
  writeFileSync(file, 'unexpected edit')
  assert.match(hc(2, 'packet', root, dir).reason, /rebaseline/)
  writeFileSync(file, original)
  const initial = hc(0, 'packet', root, dir)
  assert.equal(initial.revision, revision)
  assert.equal(initial.id, '0')
  assert.equal(initial.base, '-')
  assert.equal(hc(2, 'trace', dir, initial.id, revision).checks.title, null)
  const ledger = read(join(dir, initial.trace))
  const row = ledger.observations[0]
  assert.deepEqual(row, { check: 'title', layer: 'state', result: null, file: null })
  row.result = true
  put(join(dir, initial.trace), ledger)
  assert.equal(run('record', dir, '0', '-', revision).decision, 'pending')
  row.result = false
  row.file = 'read.json'
  put(join(dir, initial.trace), ledger)
  put(join(dir, '0/read.json'), { title: 'original' })
  assert.match(hc(2, 'packet', root, dir).reason, /exists/)
  assert.deepEqual(read(join(dir, initial.trace)), ledger)
  assert.equal(run('record', dir, '0', '-', revision).decision, 'baseline')
  assert.match(hc(2, 'packet', root, dir).reason, /kept/)
  writeFileSync(file, 'new')
  const next = hc(0, 'packet', root, dir)
  assert.equal(next.id, '1')
  assert.equal(next.base, '0')
  assert.equal(next.revision, hc(0, 'diff', root, dir).revision)
})

test('plan --pin returns an editable copy and preserves stale dependencies for review', t => {
  const { dir } = baseline(t)
  const path = join(dir, 'tasks.json')
  const original = read(path)
  const pinned = hc(0, 'plan', dir, '--pin')
  assert.deepEqual(read(path), original)
  assert.equal(pinned.tasks[1].basis, plan(dir).tasks[1].basis)
  assert.equal(pinned.tasks[0].basis, undefined)
  put(path, pinned)
  put(join(dir, '0/result.json'), { title: 'changed' })
  assert.deepEqual(plan(dir).blocked, ['fix'])
  assert.deepEqual(hc(0, 'plan', dir, '--pin'), pinned)
})

test('offline reports preserve pending decisions, escape free text and exclude evidence contents', t => {
  const { dir, root, fix, save, record } = baseline(t)
  fix.accept = 'Save <b>this</b> & the next title'
  save()
  assert.equal(record().decision, 'baseline')
  for (const flag of ['--html', '--html-ar']) {
    const html = spawnSync(process.execPath, [cli, 'report', root, dir, flag], { encoding: 'utf8' })
    assert.equal(html.status, 2)
    assert.match(html.stdout, flag === '--html-ar' ? /dir="rtl"/ : /dir="ltr"/)
    assert.match(html.stdout, /Save &lt;b&gt;this&lt;\/b&gt; &amp; the next title/)
    assert.match(html.stdout, /0\/result.json/)
    assert.doesNotMatch(html.stdout, /<script|<b>this|untouched|https?:\/\//)
  }
})
