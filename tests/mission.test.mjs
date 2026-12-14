import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fingerprint } from '../skills/proofclimb/scripts/panel.mjs'

const cli = fileURLToPath(new URL('../skills/proofclimb/scripts/hc.mjs', import.meta.url))

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'proofclimb resume '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, 'app'), run = join(dir, 'private')
  mkdirSync(root)
  const source = join(root, 'title.cjs')
  writeFileSync(source, 'console.log("old title")')
  writeFileSync(join(root, 'control.txt'), 'untouched')
  const file = (name, value) => writeFileSync(join(run, name),
    typeof value === 'string' ? value : JSON.stringify(value))
  const read = name => JSON.parse(readFileSync(join(run, name)))
  // A fresh process for every action. Only paths and files carry state across sessions.
  function hc(code, ...args) {
    const r = spawnSync(process.execPath, [cli, ...args],
      { encoding: 'utf8', env: { ...process.env, CODEX_HOME: join(dir, 'home') } })
    assert.equal(r.status, code, r.stdout + r.stderr)
    return r.stdout.startsWith('<!doctype') ? r.stdout : JSON.parse(r.stdout)
  }
  const go = (op, ...args) => hc(0, 'mission', op, root, run, ...args)
  const fail = (op, ...args) => hc(2, 'mission', op, root, run, ...args).reason
  function init(extra = []) {
    mkdirSync(run)
    file('tasks.json', { objective: 'Render the saved title', inputs: ['control.txt'], tasks: [
      { id: 'base', kind: 'discover', accept: 'A fresh read prints old title.' },
      { id: 'save', kind: 'implement', writes: ['title.cjs'], after: ['base'], accept: 'Persist new title.' },
      { id: 'check', kind: 'verify', after: ['save'], accept: 'Read new title in another process.' },
      ...extra
    ] })
    return go('init')
  }
  const approve = board => go('approve', board.planHash, 'Fixture user approved this plan locally')
  const resume = () => hc(0, 'mission', 'resume', root)
  return { dir, root, run, source, file, read, hc, go, fail, init, approve, resume }
}

test('a reviewed plan waits for consent, restores a mid-edit checkpoint and advances on real readbacks', t => {
  const { root, run, source, file, read, hc, go, fail, init, approve, resume } = fixture(t)
  const before = fingerprint(root)
  const draft = init()
  assert.equal(draft.status, 'awaiting_approval')
  assert.equal(draft.active, null)
  assert.equal(resume().next, 'base')
  assert.match(fail('finish', 'base', 'Observed title', 'readback.txt'), /approved/)
  assert.match(fail('approve', 'wrong', 'Approved locally'), /changed/)
  assert.match(fail('approve', draft.planHash), /approval/)
  assert.equal(approve(draft).active, 'base')
  assert.match(fail('finish', 'save', 'Wrong order', 'readback.txt'), /active/)
  assert.match(fail('finish', 'base', 'Observed title'), /evidence/)
  const observe = () => spawnSync(process.execPath, [source], { encoding: 'utf8' }).stdout.trim()
  file('before.txt', observe())
  assert.equal(observe(), 'old title')
  const started = go('finish', 'base', 'Printed old title', 'before.txt')
  assert.equal(started.active, 'save')
  assert.deepEqual(read('board.json').done, ['base'])
  assert.equal(fingerprint(root), before)
  assert.match(fail('finish', 'save', 'No actual change', 'before.txt'), /No implementation/)
  writeFileSync(source, 'console.log("new title")')
  const interrupted = resume()
  assert.equal(interrupted.status, 'review')
  assert.deepEqual(interrupted.changed, ['title.cjs'])
  const next = 'Check the title in a clean process before recording this change'
  assert.equal(go('pause', 'Stop during the local edit').paused, true)
  assert.equal(go('checkpoint', 'save', next).status, 'paused')
  assert.equal(go('continue').active, 'save')
  const restored = resume()
  assert.equal(restored.active, 'save')
  assert.equal(restored.checkpoint, next)
  assert.equal(restored.status, 'running')
  assert.equal(restored.revision, interrupted.revision)
  assert.equal(observe(), 'new title')
  file('patch.txt', 'Only title.cjs changed. Output = ' + observe())
  assert.equal(go('finish', 'save', 'Printed new title after edit', 'patch.txt').active, 'check')
  file('check.txt', observe())
  assert.equal(go('finish', 'check', 'Reopened and found new title', 'check.txt').active, 'handoff')
  assert.equal(hc(0, 'plan', run).active, 'handoff')
  const html = hc(0, 'overview', root, run, '--ar')
  assert.ok(html.includes('lang="ar"'))
  const snapshot = JSON.parse(html.match(/id="snapshot">(.+?)<\/script>/s)[1])
  assert.equal(snapshot.board.active, 'handoff')
  assert.equal(snapshot.board.tasks.filter(t => t.state === 'done').length, 3)
  assert.ok(!html.includes('Fixture user approved'))
  file('final.txt', 'New title on reload. Control unchanged. Restore original title.cjs if needed.')
  const end = go('finish', 'handoff', 'All readbacks and control agreed', 'final.txt')
  assert.deepEqual(end.done, ['base', 'save', 'check', 'handoff'])
  assert.equal(end.status, 'complete')
  assert.equal(resume().complete, true)
  assert.equal(hc(0, 'plan', run).complete, true)
  assert.equal(read('mission.json').events.filter(e => e.action === 'start').length, 4)
  file('final.txt', 'Different final report')
  assert.equal(resume().complete, false)
  assert.equal(resume().tasks.at(-1).state, 'stale')
  file('before.txt', 'A different baseline')
  const changed = resume()
  assert.deepEqual(changed.done, [])
  assert.equal(changed.next, 'base')
  assert.equal(go('continue').active, 'base')
})

test('reuse existing survey findings before approval without importing unsupported completion', t => {
  const { root, run, file, read, go, fail, hc, approve, resume } = fixture(t)
  const before = fingerprint(root)
  hc(0, 'survey', root, run, 'title.cjs', 'تحقق من عنوان الملف')
  const original = read('tasks.json')
  const draft = go('init', '--ar')
  assert.match(draft.phases[0].title, /\p{Script=Arabic}/u)
  assert.deepEqual(read('tasks.before-mission.json'), original)
  assert.equal(draft.tasks.at(-1).kind, 'verify')
  assert.ok(draft.tasks.find(t => t.id === 'change').decisions.length)
  assert.match(fail('approve', draft.planHash, 'Attempt to approve the default template'), /Refine/)
  file('observation.txt', 'Confirmed title.cjs at line one on the original revision')
  assert.match(fail('adopt', 'change', 'No patch yet', 'observation.txt'), /discovery/)
  const adopted = go('adopt', 'owner', 'Found the decision in title.cjs', 'observation.txt')
  assert.deepEqual(adopted.done, ['owner'])
  assert.equal(adopted.status, 'awaiting_approval')
  const edited = read('tasks.json')
  const edit = edited.tasks.find(t => t.id === 'change')
  delete edit.decisions
  edit.accept = 'Read the new title while leaving control.txt untouched.'
  file('tasks.json', edited)
  assert.match(fail('approve', adopted.planHash, 'Approved outdated plan'), /changed/)
  assert.equal(approve(resume()).active, 'baseline')
  assert.ok(hc(0, 'overview', root, run).includes('"active":"baseline"'))
  assert.equal(fingerprint(root), before)
})

test('block only the affected branch, preserve the user pause, and pick up independent work', t => {
  const { init, approve, go, fail, file, resume } = fixture(t)
  const open = approve(init([{ id: 'parallel', kind: 'discover', accept: 'Observe the unchanged control.' }]))
  assert.equal(open.active, 'base')
  const branch = go('block', 'base', 'Waiting for a fixture')
  assert.equal(branch.active, 'parallel')
  assert.ok(branch.blocked.includes('save'))
  assert.equal(go('pause', 'User requested a pause').status, 'paused')
  assert.equal(resume().status, 'paused')
  file('read.txt', 'control is untouched')
  assert.match(fail('finish', 'parallel', 'Control matched', 'read.txt'), /active/)
  assert.equal(go('continue').active, 'parallel')
  const stopped = go('finish', 'parallel', 'Control matched', 'read.txt')
  assert.equal(stopped.status, 'blocked')
  assert.equal(go('unblock', 'base', 'Isolated fixture is ready').active, 'base')
  assert.deepEqual(resume().done, ['parallel'])
})

test('reject missing, empty, linked and administrative proof and preserve state on failure', t => {
  const { dir, init, go, run, approve, file, fail, resume } = fixture(t)
  approve(init())
  file('blank.txt', '   \n ')
  symlinkSync(dir, join(run, 'link'), 'junction')
  const before = fingerprint(join(dir, 'app'))
  for (const path of ['missing.txt', 'blank.txt', 'link/app/title.cjs', '../app/title.cjs', 'mission.json', 'board.json', 'mission.lock']) {
    assert.match(fail('finish', 'base', 'Printed old title', path), /[Ee]vidence|Missing|linked|relative path/)
  }
  assert.deepEqual(resume().done, [])
  assert.equal(fingerprint(join(dir, 'app')), before)
  file('mission.lock', 'busy')
  assert.match(fail('checkpoint', 'base', 'Another writer'), /EEXIST/)
  assert.equal(go('status').active, 'base')
  file('mission.lock', String(process.pid))
  assert.match(fail('recover'), /running/)
  const exited = spawnSync(process.execPath, ['-e', ''])
  file('mission.lock', String(exited.pid))
  assert.equal(go('recover').recovered, true)
  assert.equal(go('checkpoint', 'base', 'Check the title').active, 'base')
})

test('changing scope or the reviewed objective suspends dispatch and requires reconciliation', t => {
  const { init, approve, go, file, read, fail, resume, root } = fixture(t)
  const plan = init()
  approve(plan)
  const draft = read('tasks.json')
  draft.objective = 'An expanded objective'
  file('tasks.json', draft)
  assert.equal(resume().status, 'review')
  assert.match(fail('finish', 'base', 'Old objective', 'a.txt'), /approved/)
  const fresh = go('rebase', 'Reviewed the expanded objective')
  assert.equal(fresh.status, 'awaiting_approval')
  assert.match(fail('approve', plan.planHash, 'Old plan approved'), /changed/)
  approve(fresh)
  writeFileSync(join(root, 'control.txt'), 'unexpected drift')
  assert.equal(resume().status, 'review')
  assert.match(fail('checkpoint', 'base', 'Ignore drift'), /outside/)
  assert.match(fail('finish', 'base', 'Control changed', 'observation.txt'), /outside/)
  assert.equal(go('rebase', 'Resurveyed control after separate work').status, 'awaiting_approval')
  const saved = read('mission.json')
  saved.active = { id: 'save' }
  file('mission.json', saved)
  assert.match(fail('status'), /checkpoint/)
})

test('discover missions by checkout and require a choice for parallel objectives', t => {
  const { root, run, dir, init, resume, hc } = fixture(t)
  init()
  if (process.platform === 'win32') {
    assert.equal(hc(0, 'mission', 'resume', root.toUpperCase()).objective, 'Render the saved title')
    assert.equal(hc(0, 'mission', 'resume', root.toUpperCase(), run).objective, 'Render the saved title')
  }
  const other = join(dir, 'other')
  mkdirSync(other)
  assert.equal(hc(0, 'mission', 'resume', other).status, 'missing')
  assert.match(hc(2, 'mission', 'resume', other, run).reason, /checkout/)
  const second = join(dir, 'other mission')
  hc(0, 'mission', 'new', root, second, 'title.cjs', 'Review only')
  assert.equal(resume().status, 'choose')
  assert.equal(hc(0, 'mission', 'list', root).missions.length, 2)
  assert.equal(hc(0, 'mission', 'resume', root, second).objective, 'Review only')
  assert.match(hc(2, 'mission', 'new', root, join(root, 'private'), 'title.cjs', 'Try inside checkout').reason, /outside/)
})

test('display cache problems cannot invalidate committed progress or hide the live board', t => {
  const { root, run, init, approve, resume, hc } = fixture(t)
  const board = init()
  rmSync(join(run, 'board.json'))
  mkdirSync(join(run, 'board.json'))
  const result = approve(board)
  assert.match(result.warning, /saved/)
  assert.equal(resume().active, 'base')
  assert.ok(hc(0, 'overview', root, run).includes('"active":"base"'))
})

test('a stale prerequisite interrupts the dependent without losing consent or replaying independent work', t => {
  const { init, approve, file, go, fail, resume, source } = fixture(t)
  approve(init())
  file('read.txt', 'original read')
  go('finish', 'base', 'Observed original result', 'read.txt')
  file('read.txt', 'corrected read')
  assert.equal(resume().status, 'review')
  assert.match(fail('finish', 'save', 'Ignore drift', 'read.txt'), /prerequisites/)
  assert.equal(go('continue').active, 'base')
  const fresh = go('finish', 'base', 'Reproduced original result again', 'read.txt')
  assert.equal(fresh.active, 'save')
  writeFileSync(source, 'console.log("partial")')
  go('checkpoint', 'save', 'Review partial change')
  file('read.txt', 'result has changed once more')
  assert.match(fail('continue'), /interrupted edits/)
  assert.equal(resume().checkpoint, 'Review partial change')
})
