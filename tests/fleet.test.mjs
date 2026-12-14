import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mission } from '../skills/proofclimb/scripts/mission.mjs'
import { fleet } from '../skills/proofclimb/scripts/fleet.mjs'
import { behavior } from '../skills/proofclimb/scripts/behavior.mjs'
import { checkResult } from '../skills/proofclimb/scripts/contract.mjs'
import { atlas } from '../skills/proofclimb/scripts/atlas.mjs'
import { review } from '../skills/proofclimb/scripts/review.mjs'

const cli = fileURLToPath(new URL('../skills/proofclimb/scripts/hc.mjs', import.meta.url))
const contract = (expect, author = 'dev', reviewer = 'peer') => ({
  author, reviewers: [reviewer], checks: [{ id: 'title', layer: 'execution', expect }]
})

function setup(t) {
  const base = mkdtempSync(join(tmpdir(), 'workflow test '))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const previous = process.env.CODEX_HOME
  process.env.CODEX_HOME = join(base, 'home')
  t.after(() => {
    if (previous === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = previous
  })
  const root = join(base, 'project'), run = join(base, 'private'), modules = join(base, 'programs')
  for (const dir of [root, run, modules]) mkdirSync(dir)
  const save = (name, obj) => writeFileSync(join(run, name), JSON.stringify(obj))
  const write = (name, text) => writeFileSync(join(root, name), text)
  const read = name => readFileSync(join(root, name), 'utf8')
  const go = (action, ...args) => mission(action, root, run, ...args)
  const init = (tasks, other = {}) => {
    save('tasks.json', { objective: 'Verify observed titles', tasks, ...other })
    return go('init')
  }
  const approve = draft => go('approve', draft.planHash, 'Approved local fixture only')
  const cliRun = (code, op, ...args) => {
    const r = spawnSync(process.execPath, [cli, 'fleet', op, root, run, modules, ...args], {encoding:'utf8'})
    assert.equal(r.status, code, r.stdout + r.stderr)
    return JSON.parse(r.stdout)
  }
  async function task(id, file, target, extra = '', kind = 'implement') {
    const gate = contract(target, id, id + '-peer')
    for (const actor of [id, id + '-peer']) {
      const code = [
        'import { readFileSync, writeFileSync } from "node:fs"',
        'export default async function(job) {',
        '  // separate program ' + actor,
        '  const file = ' + JSON.stringify(file),
        actor !== id ? '' : kind === 'implement' ? '  writeFileSync(file,' + JSON.stringify(target) + ')' : '',
        extra,
        '  return { summary: "Read the expected title", observations:[{ id:"title", layer:"execution", actual:readFileSync(file,"utf8") }] }',
        '}'
      ].join('\n')
      writeFileSync(join(modules, actor + '.mjs'), code)
    }
    const pins = await fleet('pins', modules)
    gate.programs = { [id]: pins[id], [id+'-peer']: pins[id+'-peer'] }
    return { id, gate, kind, reads: [file], writes: kind === 'implement' ? [file] : [], accept: 'Title is ' + target }
  }
  return { root, run, modules, go, save, write, read, init, approve, cliRun, task }
}

test('independent observations must agree at the declared layer on the current revision', t => {
  const { go, save, init, approve, write } = setup(t)
  write('title.txt', 'old')
  approve(init([{ id: 'handoff', kind:'verify', gate:contract('old'), accept:'Read old title' }], { inputs:['title.txt'] }))
  const [author, peer] = go('brief', 'handoff')
  const finish = () => go('finish', 'handoff', 'Two matching observations', 'author.json', 'peer.json')
  for (const packet of [author, peer]) {
    packet.result.summary = 'Title from an independent read'
    packet.result.observations[0].actual = 'old'
  }
  save('author.json', author)
  save('peer.json', author)
  assert.throws(finish, /witness/)
  for (const [key, value, pattern] of [['actual','other',/differs/],['layer','model',/layer/]]) {
    const other = structuredClone(peer)
    other.result.observations[0][key] = value
    save('peer.json', other)
    assert.throws(finish, pattern)
  }
  save('peer.json', { ...peer, basis:'stale' })
  assert.throws(finish, /prerequisite/)
  save('peer.json', { ...peer, scope:'unrelated' })
  assert.throws(finish, /revision/)
  save('peer.json', peer)
  assert.equal(finish().complete, true)
  assert.equal(go('audit').matched, 1)
  save('peer.json', { ...peer, result: { ...peer.result, observations: [] } })
  assert.equal(go('audit').matched, 0)
  assert.equal(go('status').tasks[0].state, 'stale')
})

test('approved parallel writers run in copies, verify independently and resume in a separate process', async t => {
  const { root, run, modules, go, write, read, init, approve, cliRun, task } = setup(t)
  write('a.txt', 'before'); write('b.txt', 'other')
  const a = await task('a', 'a.txt', 'after')
  const b = await task('b', 'b.txt', 'second')
  const final = await task('handoff', 'a.txt', 'after', '', 'verify')
  final.after = ['a','b']
  final.reads.push('b.txt')
  const draft = init([a,b,final])
  assert.equal(cliRun(2, 'run').waves.length, 0)
  approve(draft)
  const preview = await fleet('preview', root, run)
  assert.deepEqual(preview.wave.map(w => w.id), ['a','b'])
  assert.equal(cliRun(0, 'simulate').decision, 'simulated')
  assert.equal(read('a.txt'), 'before')
  assert.equal(go('status').done.length, 0)
  assert.throws(() => go('finish','a','Bypass the workers','x.json'), /fleet run/)
  const part = cliRun(2, 'run', '--limit', '2')
  assert.equal(part.waves.length, 1)
  assert.deepEqual(part.done, ['a','b'])
  assert.equal(read('b.txt'), 'second')
  assert.equal(read('a.txt'), 'after')
  assert.equal(go('resume').active, 'handoff')
  const result = cliRun(0, 'run')
  assert.equal(result.decision, 'complete')
  const check = go('audit')
  assert.equal(check.matched, 3)
  assert.deepEqual(check.attachments, [])
  assert.equal(go('status').tasks[0].witnesses.length, 2)
  assert.equal((await fleet('run', root, run, modules)).waves.length, 0)
})

test('a disagreeing reviewer rejects a candidate without blocking a separate worker', async t => {
  const { go, write, read, init, approve, cliRun, task } = setup(t)
  write('a.txt', 'original'); write('b.txt', 'other')
  const a = await task('a','a.txt','broken',
    'if (job.role === "reviewer") return {summary:"Review observed failure",observations:[{id:"title",layer:"execution",actual:"failed"}]}')
  const b = await task('b','b.txt','kept')
  approve(init([a,b]))
  const result = cliRun(1, 'run')
  assert.match(result.waves[0][0].reason, /differs/)
  assert.equal(read('a.txt'), 'original')
  assert.equal(read('b.txt'), 'kept')
  assert.deepEqual(go('status').done, ['b'])
  assert.equal(go('resume').status, 'blocked')
})

test('serializes overlapping writes and rejects changed programs without applying their outputs', async t => {
  const { modules, root, run, write, read, init, approve, cliRun, task } = setup(t)
  write('file', 'original')
  const a = await task('a','file','first')
  const b = await task('b','file','second')
  approve(init([a,b]))
  assert.equal((await fleet('preview', root, run)).wave.length, 1)
  writeFileSync(join(modules, 'a.mjs'), 'throw new Error("modified")')
  const result = cliRun(1, 'run', '--limit', '1')
  assert.match(result.waves[0][0].reason, /Program changed/)
  assert.equal(read('file'), 'original')
})

test('empty checkout supports planned additions and rejects undeclared candidate files', async t => {
  const { init, approve, read, task, cliRun } = setup(t)
  const a = await task('main','src/main.txt','created')
  const b = await task('second','out.txt','not-kept','writeFileSync("unexpected.txt","extra")')
  approve(init([a,b], { newProject:true }))
  const result = cliRun(1, 'run')
  assert.match(result.waves[0][1].reason, /Undeclared/)
  assert.equal(read('src/main.txt'),'created')
  assert.throws(() => read('out.txt'), /ENOENT/)
  assert.throws(() => read('unexpected.txt'), /ENOENT/)
})

test('cross-check declared reads and stop stale candidates if a pause arrives during evaluation', async t => {
  const { root, run, modules, go, write, read, init, approve, task } = setup(t)
  write('file', 'original'); write('other','fixture')
  const a = await task('a','file','new','await new Promise(resolve => setTimeout(resolve, 50))')
  const b = await task('b','other','next')
  b.reads.push('file')
  approve(init([a,b]))
  assert.equal((await fleet('preview', root, run)).wave.length, 1)
  const running = fleet('run', root, run, modules)
  await assert.rejects(fleet('run', root, run, modules), /EEXIST/)
  go('pause','Stop now please')
  await assert.rejects(running,/paused/)
  assert.equal(read('file'),'original')
})

test('budget terminates a stalled worker and leaves the source unchanged', async t => {
  const { write, read, init, approve, task, cliRun } = setup(t)
  write('file', 'original')
  approve(init([await task('a','file','new','await new Promise(resolve => setTimeout(resolve, 60000))')]))
  const result = cliRun(1,'run','--timeout','1')
  assert.match(result.waves[0][0].reason,/timeout/)
  assert.equal(read('file'),'original')
})

test('a private transfer preserves verified tasks and unfinished work, never implied approval', t => {
  const { root, run, go, init, approve, write, save } = setup(t)
  const next = root + '-other', dest = run + '-restored', bundle = run + '-backup.json'
  mkdirSync(next)
  write('title','old')
  approve(init([
    { id:'baseline', kind:'discover', accept:'Record old title' },
    { id:'save', kind:'implement', after:['baseline'], writes:['title'], accept:'Persist new title' }
  ]))
  save('before.json', { title:'old' })
  go('finish','baseline','Observed old title','before.json')
  write('title','partial')
  assert.throws(() => go('pack',bundle), /Reconcile/)
  go('checkpoint','save','Repeat the read before closing')
  const { digest } = go('pack',bundle)
  const restore = () => mission('restore',next,dest,bundle,digest)
  assert.throws(restore,/differ/)
  writeFileSync(join(next,'title'),'partial')
  assert.throws(() => mission('restore',next,dest,bundle,'wrong'),/digest/)
  const pending = restore()
  assert.equal(pending.status, 'awaiting_approval')
  assert.deepEqual(pending.done, ['baseline'])
  assert.equal(pending.next,'save')
  assert.equal(mission('resume',next).checkpoint, 'Repeat the read before closing')
  const backup = bundle + '-second'
  const second = mission('pack',next,dest,backup)
  const other = dest + '-second'
  assert.equal(mission('restore', next, other, backup, second.digest).checkpoint, pending.checkpoint)
  assert.equal(mission('approve', next, dest, pending.planHash, 'Confirmed restored checkout').active,'save')
  writeFileSync(join(dest,'result.txt'),'The final title')
  writeFileSync(join(next,'title'),'final')
  assert.equal(mission('finish',next,dest,'save','Read final title','result.txt').active,'handoff')
  const reset = mission('rebase',next,other,'Restore a different working copy')
  assert.equal(reset.checkpoint,null)
  assert.equal(mission('approve',next,other,reset.planHash,'Revised baseline approved').active,'baseline')
  assert.throws(restore,/new private/)
})

test('earlier successful edits keep their history without counting toward current evidence', async t => {
  const { init, approve, task, cliRun, go, write } = setup(t)
  write('file','old')
  const first = await task('first','file','one')
  const next = await task('next','file','two')
  next.after = ['first']
  const end = await task('handoff','file','two','','verify')
  end.after = ['next']
  approve(init([first, next, end]))
  assert.equal(cliRun(0,'run').decision,'complete')
  const audit = go('audit')
  assert.equal(audit.declared,3)
  assert.equal(audit.matched,2)
  assert.deepEqual(audit.historical,['first'])
})

test('partial edits to a pinned task require reconciliation before a fresh execution', async t => {
  const { init, approve, task, go, write } = setup(t)
  write('file','old')
  approve(init([await task('first','file','new')]))
  write('file','partial')
  assert.throws(() => go('checkpoint','first','Continue later'),/rebase/)
  assert.equal(go('rebase','Reviewed partial input').status,'awaiting_approval')
})

test('review finds omitted consumers and inputs, open policy, limited evidence and index drift', t => {
  const { root, run, init, write } = setup(t)
  write('source.js','export const current = 1')
  write('later.js','import { current } from "./source.js"')
  write('other.js','export const result = 1')
  write('check.js','import { result } from "./other.js"')
  const store = root + '-index'
  atlas('build',root,store)
  init([{ id:'route', kind:'implement', writes:['source.js'], decisions:['Choose the effective date'],
    accept:'Retain original ownership' }], {inputs:['check.js']})
  const report = review(root,run,store)
  assert.equal(report.decision,'review')
  assert.deepEqual(report.gaps.map(row => row.file).sort(), ['later.js','other.js'])
  assert.equal(report.evidence.questions[0].task,'route')
  write('other.js','export const result = 2')
  assert.equal(review(root,run,store).graph.stale,true)
})

test('the offline walkthrough measures actual output and leaves three unapproved lesson proposals', () => {
  const file = fileURLToPath(new URL('../examples/delivery/demo.mjs',import.meta.url))
  const res = spawnSync(process.execPath, [file,'--ar'], {encoding:'utf8'})
  assert.equal(res.status,0,res.stdout+res.stderr)
  const stats = JSON.parse(res.stdout)
  assert.equal(stats.parallel,2)
  assert.equal(stats.matched,3)
  assert.equal(stats.lessonProposals,3)
  assert.equal(stats.reused,1)
})

test('an SQLite comparison satisfies simulation checks only', () => {
  const dir = fileURLToPath(new URL('../examples/behavior/',import.meta.url))
  const run = name => behavior(join(dir,'fixture.json'),join(dir,name + '.json'))
  const data = run('candidate')
  const checks = Object.keys(data.checks).map(id => ({ id, layer:'model', expect:true }))
  assert.match(checkResult({ checks }, data), /SQLite/)
  assert.throws(() => checkResult({ checks }, run('broken')), /passing/)
  checks[0].layer = 'execution'
  assert.throws(() => checkResult({ checks }, data), /layer/)
})

test('the scope audit never treats a simulation as an observed integration or invents a business decision', t => {
  const { go, save, write, init, approve } = setup(t)
  write('title','initial')
  const gate = contract('East')
  gate.reviewers = []
  const task = {id:'handoff',kind:'verify',accept:'Original desk is preserved',gate}
  Object.assign(gate.checks[0], { area:'policy', layer:'model' })
  assert.throws(() => init([task], { inputs:['title'] }), /actual decision/)
  gate.checks[0].authority = 'library_policy_1'
  approve(init([task], { inputs:['title'] }))
  const [witness] = go('brief','handoff')
  witness.result.summary = 'Simulated branch transfer'
  witness.result.observations[0].actual = 'East'
  save('model.json',witness)
  go('finish','handoff','Original desk matched in model','model.json')
  const report = go('audit')
  assert.equal(report.boundaryChecks[0].status,'simulated')
  assert.equal(report.boundaryChecks[0].authority,'library_policy_1')
  assert.ok(report.unassessedAreas.includes('integrations'))
})
