import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mission } from '../skills/proofclimb/scripts/mission.mjs'
import { dispatch } from '../skills/proofclimb/scripts/dispatch.mjs'
import { fleet } from '../skills/proofclimb/scripts/fleet.mjs'
import { fingerprint } from '../skills/proofclimb/scripts/panel.mjs'

const cli = fileURLToPath(new URL('../skills/proofclimb/scripts/dispatch.mjs', import.meta.url))
const task = (id, file, extra = {}) => ({ id, kind: 'implement', accept: 'Repair ' + id,
  writes: [file], reads: [file], ...extra })
const gate = (author, reviewer) => ({ author, reviewers: [reviewer],
  checks: [{ id: 'desk', layer: 'execution', expect: 'West' }],
  programs: { [author]: 'a'.repeat(64), [reviewer]: 'b'.repeat(64) } })

function fixture(t, tasks) {
  const dir = mkdtempSync(join(tmpdir(), 'assignment test '))
  const before = process.env.CODEX_HOME
  process.env.CODEX_HOME = join(dir, 'private')
  t.after(() => {
    if (before === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = before
    rmSync(dir, { recursive: true, force: true })
  })
  const root = join(dir, 'app'), run = join(dir, 'mission')
  mkdirSync(root)
  mkdirSync(run)
  const save = (file, data) => writeFileSync(join(run, file), data)
  const edit = (file, contents) => writeFileSync(join(root, file), contents)
  for (const file of ['route.js', 'receipt.js', 'event.js']) edit(file, 'original')
  save('tasks.json', JSON.stringify({ objective: 'Preserve receipts after a move', inputs: ['event.js'], tasks }))
  const act = (...args) => mission(args[0], root, run, ...args.slice(1))
  const draft = act('init')
  const approve = () => act('approve', draft.planHash, 'Approved synthetic fixture only')
  const report = (...args) => dispatch(root, run, ...args)
  return { root, run, act, approve, report, save, edit }
}

test('pre-approval preview, soft links and focused assignment never trigger a transition', t => {
  const { root, run, report } = fixture(t, [
    task('notify', 'event.js', { decisions: ['Choose sender'] }),
    task('route', 'route.js'), task('receipt', 'receipt.js'),
    task('copy', 'event.js', { after: ['notify'] })
  ])
  const start = [fingerprint(root), fingerprint(run)]
  const view = report('--task', 'route', '--link', 'notify', 'route', '--ar')
  assert.equal(view.decision, 'hold')
  assert.equal(view.resume.active, null)
  assert.match(view.resume.guidance, /موافقة/)
  assert.deepEqual(view.withheld, ['notify', 'copy', 'handoff'])
  assert.deepEqual(view.waves, [['route', 'receipt']])
  assert.equal(view.briefs.length, 1)
  assert.deepEqual(view.briefs[0].related, ['notify'])
  assert.deepEqual(view.briefs[0].waiting, [])
  const all = report()
  assert.equal(all.briefs[0].blockers[0].kind, 'decision')
  assert.deepEqual(all.briefs.find(row => row.id === 'copy').blockedBy, ['notify'])
  assert.deepEqual([fingerprint(root), fingerprint(run)], start)
})

test('longest path wins before approval, dependencies advance between waves, independent work survives a block', t => {
  const { approve, act, report } = fixture(t, [
    task('display', 'receipt.js', { priority: 0 }), task('route', 'route.js', { priority: 5 }),
    task('notify', 'event.js', { after: ['route'] })
  ])
  const draft = report('--parallel', '1')
  assert.deepEqual(draft.criticalPath, ['route', 'notify', 'handoff'])
  assert.equal(draft.waves[0][0], 'route')
  assert.equal(approve().active, 'display')
  assert.deepEqual(report('--parallel', '1').waves[0], ['display'])
  act('block', 'display', 'Awaiting receipt sample')
  const view = report()
  assert.deepEqual(view.withheld, ['display', 'handoff'])
  assert.deepEqual(view.waves, [['route'], ['notify']])
  assert.equal(view.briefs[0].blockers[0].kind, 'block')
  assert.equal(view.resume.active, 'route')
  assert.deepEqual(view.fleetPreview, [])
})

test('write, read and reviewer collisions serialize while disjoint pinned workers match fleet preview', async t => {
  const { root, run, approve, report } = fixture(t, [
    task('route', 'route.js', { gate: gate('route', 'peer') }),
    task('write', 'route.js', { gate: gate('write', 'other') }),
    task('receipt', 'receipt.js', { gate: gate('PEER', 'verify') }),
    { id: 'all', kind: 'discover', accept: 'Scan consumer behavior.' },
    task('notify', 'event.js', { gate: gate('send', 'qa') })
  ])
  approve()
  const view = report()
  assert.deepEqual(view.waves[0], ['route', 'notify'])
  assert.deepEqual(view.fleetPreview, (await fleet('preview', root, run)).wave.map(job => job.id))
  assert.equal(view.briefs.find(row => row.id === 'write').deferred.file, 'route.js')
  assert.equal(view.briefs.find(row => row.id === 'receipt').deferred.actor, 'peer')
  assert.deepEqual(view.briefs[0].assignments, [
    { role: 'author', actor: 'route', writes: ['route.js'] },
    { role: 'reviewer', actor: 'peer', writes: [] }
  ])
  const all = view.briefs.find(row => row.id === 'all')
  assert.equal(all.readsAll, true)
  assert.equal(all.files.length, 3)
  assert.ok(all.wave > view.briefs[1].wave)
  assert.equal(JSON.stringify(view).includes('West'), false)
  assert.equal(JSON.stringify(view).includes('a'.repeat(64)), false)
})

test('a transferred partial checkpoint preserves the next action but requires consent on the new run', t => {
  const { root, run, approve, act, edit } = fixture(t, [task('route', 'route.js')])
  approve()
  edit('route.js', 'partial')
  act('checkpoint', 'route', 'Test transfer after restore')
  const bundle = join(run, '..', 'transfer.json')
  const packed = act('pack', bundle)
  const target = join(run, '..', 'restored')
  mission('restore', root, target, bundle, packed.digest)
  const view = dispatch(root, target)
  assert.equal(view.decision, 'hold')
  assert.equal(view.approved, false)
  assert.equal(view.resume.active, null)
  assert.equal(view.resume.recordedTask, 'route')
  assert.equal(view.resume.checkpoint, 'Test transfer after restore')
  assert.deepEqual(view.resume.partial, ['route.js'])
})

test('paused, locked or drifting missions withhold live assignments and retain partial work across processes', t => {
  const { root, run, approve, act, report, edit, save } = fixture(t, [
    task('route', 'route.js'), task('receipt', 'receipt.js')
  ])
  approve()
  edit('route.js', 'partial edit')
  assert.deepEqual(report().resume.changed, ['route.js'])
  assert.equal(report().decision, 'hold')
  act('checkpoint', 'route', 'Replay move and rejection')
  const r = spawnSync(process.execPath, [cli, root, run, '--ar'], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  const view = JSON.parse(r.stdout)
  assert.equal(view.resume.checkpoint, 'Replay move and rejection')
  assert.deepEqual(view.resume.partial, ['route.js'])
  assert.deepEqual(view.waves[0], ['route'])
  act('pause', 'Wait for owner')
  const paused = report()
  assert.equal(paused.resume.recordedTask, 'route')
  assert.equal(paused.resume.active, null)
  assert.deepEqual(paused.holds, ['paused'])
  act('continue')
  save('fleet.lock', String(process.pid))
  assert.deepEqual(report().holds, ['writer'])
  assert.equal(report().resume.active, null)
  assert.equal(readFileSync(join(root, 'route.js'), 'utf8'), 'partial edit')
})

test('current observations and attachment-only records remain distinct and tampering reopens the final review', t => {
  const check = gate('author', 'reviewer')
  delete check.programs
  const { approve, act, report, save } = fixture(t, [
    { id: 'source', kind: 'discover', accept: 'Locate the reminder selection' },
    { id: 'handoff', kind: 'verify', after: ['source'], gate: check, accept: 'Verify West' }
  ])
  approve()
  save('note.txt', 'A source observation')
  act('finish', 'source', 'Read the routing code', 'note.txt')
  for (const item of act('brief', 'handoff')) {
    item.result.summary = 'Routed one reminder'
    item.result.observations[0].actual = 'West'
    save(item.actor + '.json', JSON.stringify(item))
  }
  act('finish', 'handoff', 'Read the destination', 'author.json', 'reviewer.json')
  const complete = report()
  assert.equal(complete.decision, 'complete')
  assert.deepEqual(complete.waves, [])
  assert.equal(complete.evidence.matched, 1)
  assert.deepEqual(complete.evidence.attachments, ['source'])
  assert.equal(complete.resume.lastEvidence.retained, true)
  save('reviewer.json', '{}')
  const changed = report()
  assert.equal(changed.decision, 'hold')
  assert.deepEqual(changed.evidence.invalidated, ['handoff'])
  assert.equal(changed.evidence.matched, 0)
  assert.equal(changed.resume.lastEvidence.retained, false)
  assert.deepEqual(changed.waves, [['handoff']])
})

test('invalid flags, missing links, expired prerequisites and ambiguous file aliases fail closed', t => {
  const { report, save, run } = fixture(t, [
    task('old', 'receipt.js', { expires: '2000-01-01T00:00:00Z' }),
    task('current', 'route.js')
  ])
  assert.deepEqual(report().withheld, ['old', 'handoff'])
  for (const args of [['--parallel', '9'], ['--parallel', '0'], ['--ar', '--ar'], ['--other'],
    ['--link', 'old', 'old'], ['--link', 'old'], ['--task', 'missing']]) assert.throws(() => report(...args))
  const plan = JSON.parse(readFileSync(join(run, 'tasks.json')))
  plan.inputs.push('EVENT.js')
  save('tasks.json', JSON.stringify(plan))
  assert.throws(() => report(), /aliases/)
})
