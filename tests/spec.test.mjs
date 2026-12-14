import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mission } from '../skills/proofclimb/scripts/mission.mjs'
import { spec } from '../skills/proofclimb/scripts/spec.mjs'

const sample = fileURLToPath(new URL('../examples/spec/contract.json', import.meta.url))
const contains = (result, reason) => result.gaps.some(g => g.reason.includes(reason))

function setup(t) {
  const folder = mkdtempSync(join(tmpdir(),'spec checks '))
  const root = join(folder,'app'), run = join(folder,'run'), file = join(folder,'contract.json')
  const prior = process.env.CODEX_HOME
  process.env.CODEX_HOME = join(folder,'home')
  t.after(() => {
    if (prior === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = prior
    rmSync(folder, {recursive:true,force:true})
  })
  mkdirSync(root)
  mkdirSync(run)
  const data = JSON.parse(readFileSync(sample,'utf8'))
  const save = () => writeFileSync(file,JSON.stringify(data))
  const check = () => { save(); return spec(file) }
  const live = () => { save(); return spec(file,root,run) }
  return { root, run, file, data, check, live }
}

test('business delta preserves historical readers and keeps questions in prerequisite order', t => {
  const { data, check } = setup(t)
  const result = check()
  assert.equal(result.decision,'mapped')
  assert.equal(result.pin.expect,spec(sample).pin.expect)
  assert.deepEqual(result.delta.changed,['routing','next'])
  assert.deepEqual(result.delta.retained,['receipt','export','rejection','retry'])
  for (const choice of data.decisions) delete choice.authority
  assert.deepEqual(check().questions.map(x => x.id),['future'])
  data.decisions[0].authority = 'Owner meeting 12'
  assert.deepEqual(check().questions.map(x => x.id),['delivery'])
  data.decisions[1].authority = 'Owner meeting 13'
  data.decisions[1].question = data.decisions[0].question.toUpperCase()
  assert.ok(contains(check(),'Repeated decision'))
  data.decisions[0].after = ['delivery']
  assert.throws(check,/cyclic/)
})

test('silent deletions, accidental control changes and conflicting claims remain visible', t => {
  const { data, check } = setup(t)
  const [route,receipt] = data.rules
  receipt.expect = 'West'
  route.controls = ['next']
  data.rules.pop()
  data.rules.push({...route,id:'other',expect:'East',effect:'added'})
  const result = check()
  for (const problem of ['no disposition','differs','retained control','duplicate scenario','Duplicate verification','not linked'])
    assert.ok(contains(result,problem), problem)
  assert.equal(result.decision,'review')
})

test('a removed capability needs an explicit replacement and an absence check', t => {
  const { data, check } = setup(t)
  const last = data.rules.at(-1)
  last.effect = 'removed'
  last.expect = false
  assert.ok(contains(check(),'Removal requires'))
  last.reason = 'Retire the obsolete worker.'
  last.migration = 'Move delayed events to the new queue.'
  assert.equal(check().decision,'mapped')
  data.baseline.pop()
  last.effect = 'added'
  assert.deepEqual(check().delta.added,['next'])
})

test('malformed, ambiguous or invented input cannot yield a valid contract', t => {
  const { data, file, check } = setup(t)
  writeFileSync(file,'{"rules":true,"r\\u0075les":false}')
  assert.throws(() => spec(file),/Duplicate JSON/)
  writeFileSync(file,'{"rules":1e999}')
  assert.throws(() => spec(file),/large numbers/)
  assert.throws(() => spec(file,'only-root'),/Usage/)
  for (const [field, value] of [
    ['impact',['../outside']],['subject','TODO'],['layer','model'],['policy','unknown'],['typo',true]
  ]) {
    const copy = structuredClone(data.rules[0])
    data.rules[0][field] = value
    assert.throws(check)
    data.rules[0] = copy
  }
  data.rules.push(data.rules[0])
  assert.throws(check,/duplicate ID/)
})

function scenario(t) {
  const env = setup(t)
  const { root, run, check } = env
  const write = (name,text) => writeFileSync(join(root,name),text)
  const save = (name,value) => writeFileSync(join(run,name),JSON.stringify(value))
  const go = (action,...args) => mission(action,root,run,...args)
  write('member.mjs','export const move = (m,to) => to === "West" ? {...m,current:to} : m')
  for (const reader of ['receipt','export']) write(reader+'.mjs','export default row => row.issued')
  write('worker.mjs','export default (row,event,seen) => { seen.add(row.loan); return row.issued }')
  const mapped = check()
  const gate = {author:'qa', reviewers:[], checks:[...mapped.mapping.map(m => m.check),mapped.pin]}
  const plan = {
    objective:'Route future reminders while preserving old loans.',
    inputs:['member.mjs','receipt.mjs','export.mjs'],
    tasks:[
      {id:'deliver',kind:'implement',accept:'Send to the current branch once per loan and event.',writes:['worker.mjs']},
      {id:'handoff',kind:'verify',after:['deliver'],accept:'Run receipt and retry checks.',gate}
    ]
  }
  const init = () => { save('tasks.json',plan); return go('init') }
  return {...env, write, save, go, gate, plan, init}
}

test('a selected mission must cover the affected paths, task dependencies, checks and policy references', t => {
  const { gate, plan, init, live, write, data } = scenario(t)
  gate.checks[0].authority = 'Wrong decision'
  gate.checks[1].layer = 'model'
  gate.checks[2].expect = 'West'
  gate.checks.push({id:'other',layer:'state',area:'policy',authority:'Unknown owner',expect:true})
  write('extra.mjs','export default 1')
  plan.tasks[0].writes.push('extra.mjs')
  plan.tasks[1].reads = ['worker.mjs','member.mjs']
  init()
  data.rules[3].owner = 'absent'
  delete data.decisions[1].choice
  const result = live()
  assert.equal(result.decision,'review')
  assert.deepEqual(result.gaps.filter(g => g.reason.includes('mismatch')).map(g => g.id), ['routing','receipt','export'])
  assert.ok(result.gaps.some(g => g.id === 'next' && g.reason === 'Unresolved policy'))
  for (const problem of ['Unmapped write','Unmapped policy','scope','open question','dependency path','pin','stale','Unknown owning'])
    assert.ok(contains(result,problem), problem)
})

test('a retained control on a separate branch cannot prove it survived a later edit', t => {
  const { plan, gate, data, check, init, live } = scenario(t)
  data.rules[1].verify = 'early'
  data.rules[1].owner = 'early'
  const [receipt] = gate.checks.splice(1,1)
  gate.checks[gate.checks.length-1] = check().pin
  plan.tasks.push({id:'early',kind:'verify',accept:'Check the receipt before moving.',
    gate:{author:'clerk',reviewers:[],checks:[receipt]}})
  plan.tasks[1].after.push('early')
  init()
  assert.ok(contains(live(),'Control must follow'))
})

test('a completed mission cannot establish a reader that was never present', t => {
  const { gate, plan, data, check, init, go, live, save, write } = scenario(t)
  plan.inputs.push('unavailable.mjs')
  data.rules[2].impact.push('unavailable.mjs')
  gate.checks[gate.checks.length-1] = check().pin
  go('approve',init().planHash,'Local fixture only')
  write('worker.mjs','export default row => row.current')
  save('edit.json',{fixture:'Simplified sender'})
  go('finish','deliver','Updated the sender','edit.json')
  // Deliberately bogus passing measurements expose a claimed reader absent on disk.
  const [report] = go('brief','handoff')
  report.result.summary = 'Simulated report for a nonexistent reader'
  for (const item of report.result.observations) item.actual = gate.checks.find(c => c.id === item.id).expect
  save('report.json',report)
  assert.equal(go('finish','handoff','Simulated results','report.json').complete,true)
  const compared = live()
  assert.equal(compared.decision,'review')
  assert.ok(compared.gaps.some(g => g.reason === 'Missing impacted file' && g.detail === 'unavailable.mjs'))
})

test('live contract matches real fixture observations and reopens on contract, report or project drift', async t => {
  const { init, live, go, write, save, root, data, check, plan, gate } = scenario(t)
  data.baseline[0].probe = {task:'baseline',check:'oldRoute',layer:'execution'}
  const mapping = check()
  gate.checks[gate.checks.length - 1] = mapping.pin
  plan.tasks[0].after = ['baseline']
  plan.tasks.unshift({id:'baseline',kind:'discover',accept:'Measure the previous reminder destination.',
    gate:{author:'observer',reviewers:[],checks:[mapping.probes[0].check]}})
  const draft = init()
  assert.equal(live().decision,'review')
  go('approve',draft.planHash,'Local synthetic example only')
  const original = await import(pathToFileURL(join(root,'worker.mjs')).href + '?before')
  const [baseline] = go('brief','baseline')
  baseline.result.summary = 'Read destination on the original transfer fixture.'
  baseline.result.observations[0].actual = original.default({loan:7,current:'West',issued:'East'},1,new Set())
  save('before.json',baseline)
  go('finish','baseline','Observed the East destination','before.json')
  write('worker.mjs','export default (row,event,seen) => { seen.add(row.loan + ":" + event); return row.current }')
  save('edit.json',{result:'Changed the sender for the fixture.'})
  go('finish','deliver','Updated routing and delivery key','edit.json')
  const load = name => import(pathToFileURL(join(root,name+'.mjs')).href)
  const {move} = await load('member')
  const {default:issue} = await load('receipt')
  const {default:report} = await load('export')
  const {default:send} = await load('worker')
  const row = {current:'East',issued:'East',loan:7}
  const moved = move(row,'West'), deliveries = new Set()
  const destination = send(moved,1,deliveries)
  send(moved,1,deliveries)
  const once = deliveries.size
  send(moved,2,deliveries)
  const observations = {destination, issued:issue(moved), delayed:report(moved),
    unchanged:move(row,'Invalid').current, once, separate:deliveries.size, contract:check().pin.expect}
  const [brief] = go('brief','handoff')
  brief.result.summary = 'Read four fixture modules and replayed two events.'
  for (const observation of brief.result.observations) observation.actual = observations[observation.id]
  save('qa.json',brief)
  go('finish','handoff','Compared both readers and delivery counts','qa.json')
  assert.equal(live().decision,'matched')
  assert.equal(live().probes[0].historical,true)
  assert.equal(live().referencedOnly.length,5)
  data.baseline[0].value = 'South'
  assert.ok(contains(live(),'discovery evidence'))
  data.baseline[0].value = 'East'
  data.rules[0].actor = 'another operator'
  assert.ok(contains(live(),'pin'))
  data.rules[0].actor = 'worker'
  save('qa.json',{missing:true})
  assert.ok(contains(live(),'stale'))
  save('qa.json',brief)
  assert.equal(live().decision,'matched')
  write('export.mjs','export default row => row.current')
  assert.ok(contains(live(),'stale'))
})
