import assert from 'node:assert/strict'
import test from 'node:test'
import { linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { journal } from '../skills/proofclimb/scripts/journal.mjs'
import { memory } from '../skills/proofclimb/scripts/memory.mjs'
import { mission } from '../skills/proofclimb/scripts/mission.mjs'
import { digest } from '../skills/proofclimb/scripts/progress.mjs'

const script = fileURLToPath(new URL('../skills/proofclimb/scripts/journal.mjs', import.meta.url))
const example = { id: 'reopen', kind: 'lesson', topic: 'draft title',
  summary: 'Reopening lost the new label.', practice: 'Reopen the draft after saving it.',
  sources: ['save.js'], evidence: ['evidence/result.txt'] }
const base = 'raw-source-content'
const proof = 'raw-observation-content'
const context = 'fixture-v1'

function fixture(t) {
  const tmp = mkdtempSync(join(tmpdir(), 'journal session '))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const root = join(tmp, 'project'), store = join(tmp, 'private'), run = join(tmp, 'run')
  mkdirSync(root)
  mkdirSync(run)
  mkdirSync(join(store, 'evidence'), {recursive:true})
  const put = (name, value) => writeFileSync(join(store, name), typeof value === 'string' ? value : JSON.stringify(value))
  const get = file => readFileSync(join(store, file), 'utf8')
  const go = (action, ...args) => journal(action, root, store, context, ...args)
  const add = (...entries) => {
    put('journal-inbox.json', {entries})
    return go('add')
  }
  function accept(id, ...args) {
    const row = go('recall').proposed.find(r => r.id === id)
    assert.ok(row, id + ' must be a proposal')
    return go('review', id, row.basis, 'accept', 'Checked against fresh read', ...args)
  }
  function cli(...args) {
    const r = spawnSync(process.execPath, [script, args[0], root, store, context, ...args.slice(1)], {encoding:'utf8'})
    return {status:r.status, ...JSON.parse(r.stdout)}
  }
  put('evidence/result.txt', proof)
  writeFileSync(join(root, 'save.js'), base)
  return {tmp, root, store, run, put, get, go, add, accept, cli}
}

test('a reviewed lesson survives new processes, pins local inputs and rejects unreviewed or drifted findings', t => {
  const {put, get, cli, go, root, store} = fixture(t)
  put('journal-inbox.json', {entries:[example]})
  const saved = cli('add')
  assert.equal(saved.status, 0)
  assert.deepEqual(saved.fresh, [])
  const row = saved.proposed[0]
  assert.match(row.basis, /^[a-f0-9]{64}$/)
  assert.equal(cli('review', row.id, 'wrong', 'accept', 'Reviewed').status, 2)
  put('evidence/result.txt', 'different output')
  assert.equal(cli('review', row.id, row.basis, 'accept', 'Reviewed').status, 2)
  put('evidence/result.txt', proof)
  const approved = cli('review', row.id, row.basis, 'accept', 'Read back on clean fixture')
  assert.equal(approved.status, 0)
  assert.equal(approved.fresh[0].practice, example.practice)
  const before = get('journal.json')
  assert.doesNotMatch(before, /raw-observation|raw-source/)
  assert.equal(cli('recall', 'DRAFT').fresh[0].id, row.id)
  assert.deepEqual(cli('recall', 'not-applicable').fresh, [])
  assert.equal(get('journal.json'), before)
  assert.deepEqual(journal('recall', root, store, 'fixture-v2').fresh, [])
  writeFileSync(join(root,'save.js'), 'other implementation')
  assert.equal(cli('recall').status, 2)
  assert.equal(go('recall').stale[0].reasons[0], 'Source changed or missing')
  unlinkSync(join(root,'save.js'))
  assert.deepEqual(go('recall').fresh, [])
  writeFileSync(join(root,'save.js'), base)
  unlinkSync(join(store,'evidence/result.txt'))
  assert.match(go('recall').stale[0].reasons[0], /Evidence/)
})

test('policy review needs a reference and explicit supersession, with no fallback to an old decision', t => {
  const {go, put, add, accept} = fixture(t)
  const policy = { ...example, kind:'decision' }
  add(policy)
  assert.throws(() => accept(policy.id), /owner/)
  accept(policy.id, 'owner-note-1')
  const revised = { ...policy, id:'revision', summary:'New drafts must include an explicit title.' }
  assert.throws(() => add(revised), /explicitly/)
  put('evidence/new.txt', 'new rule')
  const change = { ...revised, evidence:['evidence/new.txt'], supersedes:policy.id }
  const staged = add(change, { ...change, id:'competing' })
  assert.deepEqual(staged.fresh.map(r => r.id), [policy.id])
  const current = accept(change.id, 'owner-note-2')
  assert.deepEqual(current.archived, [{id:policy.id, state:'superseded'}])
  assert.equal(current.fresh[0].review.owner, 'owner-note-2')
  assert.throws(() => accept('competing','owner-note-3'), /Supersede/)
  const other = current.proposed[0]
  go('review',other.id,other.basis,'reject','Superseded while under review')
  put('evidence/new.txt', 'unreviewed change')
  const stale = go('recall')
  assert.deepEqual(stale.fresh, [])
  assert.equal(stale.archived.length, 2)
  assert.equal(stale.stale[0].id,'revision')
})

test('recommend a check for distinct repeated failures and stop recommending it after evidence expires', t => {
  const {go, add, accept, put} = fixture(t)
  let clock = Date.now()
  t.mock.method(Date, 'now', () => clock)
  const issue = { ...example, kind:'failure', topic:'حفظ العنوان' }
  put('evidence/renamed.txt', proof)
  put('evidence/unit.txt', 'second observed incident')
  add(issue, { ...issue, id:'copy', evidence:['evidence/renamed.txt'] },
    { ...issue, id:'second', evidence:['evidence/unit.txt'], expires:new Date(clock + 5000).toISOString() })
  accept(issue.id)
  assert.deepEqual(accept('copy').recurring, [])
  accept('second')
  const report = go('recall','العنوان')
  assert.equal(report.recurring[0].failures.length, 2)
  assert.ok(report.recurring[0].failures.includes('second'))
  assert.deepEqual(go('recall','other').recurring, [])
  clock += 6000
  assert.deepEqual(go('recall').recurring, [])
  assert.equal(go('recall').stale[0].reasons[0], 'Expired')
})

test('link project memory to its transitive sources and retire suggestions on dependency drift', t => {
  const {root, store, go, put, add, accept} = fixture(t)
  writeFileSync(join(root,'read.js'),'read')
  const parent = {id:'title', kind:'rule', summary:'Save persists the title', sources:example.sources, evidence:example.evidence}
  const child = { ...parent, id:'view', after:['title'], sources:['read.js'], summary:'Reopen reuses the saved title' }
  put('notes.json', {notes:[child,parent]})
  memory('save',root,store,context)
  const {sources,evidence,...entry} = example
  add({ ...entry,note:'view' })
  assert.deepEqual(accept(example.id).fresh[0].sources,['read.js','save.js'])
  put('notes.json', {notes:[{ ...child,summary:'The read path changed' }]})
  memory('save',root,store,context)
  assert.deepEqual(go('recall').stale[0].reasons, ['Memory changed or stale'])
  add({ ...entry,id:'revised-view',note:'view' })
  accept('revised-view')
  writeFileSync(join(root,'save.js'),'revised implementation')
  assert.deepEqual(go('recall').fresh, [])
  assert.throws(() => add({ ...entry,id:'another',note:'view' }), /stale/)
})

test('a mission can yield blocked, failed and successful lessons without changing the mission or auto-approving work', t => {
  const {root, tmp, run, put, get, go, accept} = fixture(t)
  const prior = process.env.CODEX_HOME
  process.env.CODEX_HOME = join(tmp,'home')
  t.after(() => { if (prior === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = prior })
  writeFileSync(join(run,'tasks.json'), JSON.stringify({objective:'Verify persistence',inputs:['save.js'],
    tasks:[{id:'lookup',kind:'discover',accept:'Inspect original persisted title.'}]}))
  const step = (cmd,...args) => mission(cmd,root,run,...args)
  const plan = step('init')
  step('approve',plan.planHash,'Local fixture only')
  const {evidence,...entry} = { ...example, task:'lookup' }
  put('journal-inbox.json',{entries:[{ ...entry,kind:'success' }]})
  assert.throws(() => go('add',run), /completion/)
  step('block','lookup','Test database fixture is missing')
  const failure = { ...entry,id:'offline',kind:'failure' }
  put('journal-inbox.json',{entries:[failure]})
  assert.throws(() => go('add',run), /failure evidence/)
  put('journal-inbox.json',{entries:[{ ...entry,kind:'blocker' },{ ...failure,evidence }]})
  const original = readFileSync(join(run,'mission.json'))
  const staged = go('add',run)
  assert.equal(staged.proposed.length, 2)
  accept('offline')
  accept(entry.id)
  assert.deepEqual(readFileSync(join(run,'mission.json')),original)
  step('unblock','lookup','Restored the fixture')
  writeFileSync(join(run,'observed.txt'),'raw-readback-result')
  step('finish','lookup','Read title matched the existing draft','observed.txt')
  put('journal-inbox.json',{entries:[{ ...entry,id:'readback',kind:'success' }]})
  go('add',run)
  assert.equal(accept('readback').fresh.length,3)
  assert.doesNotMatch(get('journal.json'), /raw-readback-result|Test database fixture is missing/)
  writeFileSync(join(run,'observed.txt'),'changed readback')
  assert.deepEqual(go('recall').stale[0].reasons,['Mission proof changed or stale'])
  assert.equal(go('recall').fresh.length,2)
  rmSync(run,{recursive:true,force:true})
  assert.deepEqual(go('recall').fresh,[])
})

test('mine mission event drafts without copying private text, granting consent or replaying an older interruption', t => {
  const {root, tmp, run, put, store, go} = fixture(t)
  const prior = process.env.CODEX_HOME
  process.env.CODEX_HOME = join(tmp,'home')
  t.after(() => { if (prior === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = prior })
  writeFileSync(join(run,'tasks.json'), JSON.stringify({objective:'Observe a draft',inputs:['save.js'],
    tasks:[{id:'read',kind:'discover',accept:'Read the draft again.'}]}))
  const step = (cmd,...args) => mission(cmd,root,run,...args)
  const plan = step('init')
  step('approve',plan.planHash,'Local fixture only')
  step('block','read','Private fixture details')
  const initial = go('suggest',run)
  assert.equal(initial.entries[0].kind,'blocker')
  assert.deepEqual(readdirSync(store),['evidence'])
  assert.doesNotMatch(JSON.stringify(initial),/Private fixture details/)
  put('journal-inbox.json',{entries:initial.entries})
  step('unblock','read','Restored')
  step('block','read','A new blocker')
  assert.throws(() => go('add',run),/event changed/)
  step('unblock','read','Restored again')
  writeFileSync(join(run,'read.txt'),'private raw output')
  step('finish','read','Private readback','read.txt')
  const {entries} = go('suggest',run)
  assert.deepEqual(entries.map(e => e.kind),['blocker','success'])
  assert.match(entries[1].summary,/after an interruption/)
  assert.doesNotMatch(JSON.stringify(entries),/Private readback|private raw output/)
  put('journal-inbox.json',{entries})
  assert.deepEqual(go('add',run).fresh,[])
  assert.deepEqual(go('suggest',run).entries,[])
})

test('portable bundles contain selected metadata only, require local replay, and cannot transfer consent', t => {
  const source = fixture(t), target = fixture(t), file = 'portable.json'
  source.add({...example,kind:'decision'})
  const publicText = {id:example.id,summary:'Tested a new label.',practice:'Reload and compare.'}
  source.put('journal-share.json',{entries:[publicText]})
  assert.throws(() => source.go('export',file), /reviewed/)
  source.accept(example.id,'private-owner')
  source.go('export',file)
  assert.throws(() => source.go('export',file), /EEXIST/)
  const bundle = source.get(file)
  for (const forbidden of ['save.js','raw-observation','private-owner',example.practice,'result.txt',source.root,context]) {
    assert.ok(!bundle.includes(forbidden))
  }
  target.put(file,bundle)
  assert.equal(target.go('inspect',file).decision,'unbound')
  assert.throws(() => journal('inspect',target.root,target.store,'other',file), /mismatch/)
  target.put('journal-bindings.json',{entries:[{id:example.id,sources:['save.js'],evidence:example.evidence}]})
  target.put('evidence/result.txt','Local readback')
  const review = target.go('inspect',file)
  assert.equal(review.entries[0].summary,publicText.summary)
  target.put('evidence/result.txt','Different local readback')
  assert.throws(() => target.go('import',file,review.basis), /Inspect/)
  writeFileSync(join(target.root,'save.js'),'modified checkout')
  assert.throws(() => target.go('inspect',file), /Source mismatch/)
  writeFileSync(join(target.root,'save.js'),base)
  target.put(file,bundle.replace('Tested','Changed'))
  assert.throws(() => target.go('inspect',file), /integrity/)
  const {checksum,...changed} = JSON.parse(bundle)
  changed.entries[0].approved = true
  target.put(file,{...changed, checksum:digest(changed)})
  assert.throws(() => target.go('inspect',file), /Unexpected/)
  target.put(file,bundle)
  const verified = target.go('inspect',file)
  const received = target.go('import',file,verified.basis)
  assert.deepEqual(received.fresh, [])
  assert.equal(received.proposed[0].practice, publicText.practice)
  assert.throws(() => target.go('import',file,verified.basis), /duplicate/)
  assert.throws(() => target.accept(example.id), /owner/)
  assert.equal(target.accept(example.id,'local-policy-review').fresh.length,1)
})

test('a historical baseline cannot be rebranded as current proof after a mission edits the source', t => {
  const {root, tmp, run, go, put, accept} = fixture(t)
  const prior = process.env.CODEX_HOME
  process.env.CODEX_HOME = join(tmp,'home')
  t.after(() => { if (prior === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = prior })
  const expires = new Date(Date.now() + 60000).toISOString()
  writeFileSync(join(run,'tasks.json'),JSON.stringify({objective:'Fix title',inputs:['save.js'],tasks:[
    {id:'base',kind:'discover',accept:'Observe original lookup',expires},
    {id:'fix',kind:'implement',accept:'Write new title',writes:['save.js'],after:['base']}
  ]}))
  const step = (cmd,...args) => mission(cmd,root,run,...args)
  step('approve',step('init').planHash,'Local fixture only')
  writeFileSync(join(run,'before.txt'), proof)
  step('finish','base','Read old title','before.txt')
  writeFileSync(join(root,'save.js'),'new title')
  writeFileSync(join(run,'after.txt'),'Confirmed new title')
  step('finish','fix','Verified new title','after.txt')
  const drafts = go('suggest',run)
  assert.deepEqual(drafts.needsReplay,['base'])
  assert.deepEqual(drafts.entries.map(e => e.task),['fix'])
  put('journal-inbox.json',{entries:[{...example,task:'base'}]})
  assert.throws(() => go('add',run),/fresh local replay/)
  put('evidence/result.txt','New replay with updated fixture')
  go('add',run)
  const active = accept(example.id).fresh[0]
  assert.equal(active.historical,true)
  assert.equal(active.expires,expires)
})

test('reject malformed records, linked proof, accidental private text, altered history and mixed checkouts', t => {
  const {add, go, put, root, store, get} = fixture(t)
  const other = fixture(t)
  assert.throws(() => journal('add',root,root,context), /outside/)
  symlinkSync(root,join(store,'evidence','link'),process.platform==='win32'?'junction':'dir')
  linkSync(join(store,'evidence/result.txt'),join(store,'evidence/linked.txt'))
  assert.throws(() => add(example),/unlinked/)
  unlinkSync(join(store,'evidence/linked.txt'))
  for (const patch of [
    {id:'../a'}, {sources:['../project/save.js']}, {sources:['.env']}, {evidence:[]},
    {evidence:['journal.json']}, {evidence:['evidence/link/save.js']}, {summary:'customer@example.com'},
    {practice:'Read /home/user/private'}, {approved:true}, {expires:'2024-02-30T00:00:00Z'}
  ]) assert.throws(() => add({...example,...patch}))
  assert.throws(() => add(example,example), /distinct/)
  add(example)
  assert.throws(() => journal('recall',other.root,store,context), /checkout/)
  put('journal.lock','busy')
  assert.throws(() => add({...example,id:'later'}), /EEXIST/)
  put('journal.json',get('journal.json').replace('Reopening','Changed'))
  assert.throws(() => go('recall'), /damaged/)
})
