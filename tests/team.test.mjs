import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { graph } from '../skills/proofclimb/scripts/graph.mjs'
import { plan } from '../skills/proofclimb/scripts/plan.mjs'
import { adapt,team,pinReviews } from '../skills/proofclimb/scripts/team.mjs'
import { rules } from '../skills/proofclimb/scripts/rules.mjs'
const cli = fileURLToPath(new URL('../skills/proofclimb/scripts/hc.mjs', import.meta.url))

function setup(t) {
  const base=mkdtempSync(join(tmpdir(),'hc-team-'))
  t.after(()=>rmSync(base,{recursive:true,force:true}))
  const root=join(base,'app'),dir=join(base,'run')
  mkdirSync(root)
  mkdirSync(dir)
  const set=(path,v)=>writeFileSync(join(dir,path),JSON.stringify(v))
  const project=(path,v)=>writeFileSync(join(root,path),v)
  project('service.js','export function move(item,id){ if (item.active) item.desk_id=id }')
  project('export.sql','SELECT desk_id FROM item')
  const map=graph(root,'service.js')
  set('graph.json',map)
  const settings={objective:'Keep the original receipt',roles:['logic','reviewer'],requireReview:true,minutesPerTask:4,contextPerTask:250}
  set('coordination.json',settings)
  set('tasks.json',{tasks:[
    {id:'discovery',kind:'discover',accept:'Compare queue and receipt'},
    {id:'move',kind:'implement',accept:'Preserve receipt',writes:['service.js']},
    {id:'other',kind:'implement',accept:'Adjust unrelated page',writes:['about.html']},
    {id:'verify',kind:'verify',after:['move'],accept:'Replay the transfer'}]})
  const basis=team(dir,'logic').basis
  function respond(role,value) {
    const file=role+'.json'
    set(file,{value})
    return {role,reviewer:role+'-001',basis,findings:[{claim:'original-desk',status:'confirmed',value,evidence:[file]}]}
  }
  set('findings.json',[respond('logic',true),respond('reviewer',false)])
  const responses=pinReviews(dir,'findings')
  rmSync(join(dir,'findings.json'))
  return {root,dir,settings,map,set,project,responses}
}

test('independent briefs withhold peer conclusions and premature implementation', t=>{
  const {root,dir,set,responses}=setup(t)
  const initial=team(dir)
  assert.equal(initial.decision,'pending')
  assert.equal(initial.agents.find(a=>a.id==='implementer').state,'waiting')
  set('findings.json',responses)
  const brief=spawnSync(process.execPath,[cli,'team',dir,'--brief','logic'],{encoding:'utf8'})
  assert.equal(brief.status,0,brief.stdout)
  assert.doesNotMatch(brief.stdout,/original-desk|reviewer-001/)
  const {conflicts}=team(dir)
  assert.equal(conflicts.length,1)
  assert.ok(adapt(root,dir).affected.includes('move'))
  set('decision.txt','Verified issuing desk against original receipt')
  set('rulings.json',[{basis:conflicts[0].basis,claim:'original-desk',value:true,reason:'Confirmed issuing record',evidence:['decision.txt']}])
  assert.equal(team(dir).decision,'pending')
  set('rulings.json',pinReviews(dir,'rulings'))
  assert.equal(team(dir).decision,'reviewed')
  assert.equal(adapt(root,dir).decision,'aligned')
  set('decision.txt','altered')
  assert.equal(team(dir).decision,'pending')
  assert.throws(()=>pinReviews(dir,'rulings'),/changed/)
  set('logic.json','different evidence')
  assert.equal(team(dir).decision,'pending')
})

test('a changed artifact blocks agreeing reviewers and a partial mandatory review stays pending',t=>{
  const {dir,set,responses,map}=setup(t)
  for(const row of responses) row.findings[0].claim=map.rules[0].id
  const second=responses[1].findings[0]
  set('findings.json',[responses[0]])
  assert.equal(rules(dir).decision,'pending')
  second.status='unknown'
  second.value=null
  set('findings.json',responses)
  assert.equal(team(dir).conflicts.length,0)
  assert.equal(rules(dir).rules[0].status,'hypothesis')
  second.status='confirmed'
  second.value=true
  set('reviewer.json',{value:true})
  delete second.hashes
  set('findings.json',responses)
  assert.equal(team(dir).decision,'pending')
  set('findings.json',pinReviews(dir,'findings'))
  assert.equal(rules(dir).decision,'classified')
  set('logic.json',{value:false})
  assert.equal(team(dir).decision,'pending')
  assert.throws(()=>pinReviews(dir,'findings'),/changed/)
  assert.equal(rules(dir).decision,'pending')
})

test('changed writers invalidate independent SQL consumers and inaccessible records never align',t=>{
  const {dir,root,set,settings,project}=setup(t)
  set('coordination.json',{...settings,requireReview:false})
  set('tasks.json',{tasks:['service.js','export.sql','other.md'].map((p,i)=>
    ({id:'t'+i,kind:'implement',accept:p,writes:[p]}))})
  project('service.js','export function move(item,id){ item.desk_id=id+1 }')
  const current=adapt(root,dir)
  assert.deepEqual(current.affected,['t0','t1'])
  assert.deepEqual(current.batches.flat(),['t2'])
  set('graph.json',graph(root,'service.js'))
  set('memory.json',{decision:'pending',reason:'Memory unavailable'})
  assert.equal(adapt(root,dir).decision,'pending')
})

test('duplicate participants cannot claim independence and edited objectives invalidate reviews',t=>{
  const {dir,set,settings,responses}=setup(t)
  set('findings.json',[responses[0],{...responses[1],reviewer:responses[0].reviewer}])
  assert.throws(()=>team(dir),/distinct/)
  set('findings.json',responses)
  set('coordination.json',{...settings,objective:'Move every receipt'})
  assert.equal(team(dir).open.length,2)
})

test('the adaptive draft invalidates only dependent paths and outputs a valid DAG without overwriting inputs',t=>{
  const {root,dir,set,settings,map}=setup(t)
  set('coordination.json',{...settings,requireReview:false})
  set('runtime.json',{revision:map.revision,decision:'pending',unexpected:[{source:'service.js',kind:'queue',target:'remind'}]})
  const before=readFileSync(join(dir,'tasks.json'))
  const result=adapt(root,dir)
  assert.deepEqual(result.affected,['move','verify'])
  assert.equal(result.leads.length,1)
  assert.equal(result.priorities.find(r=>r.id==='move').estimatedMinutes,12)
  assert.equal(result.priorities.find(r=>r.id==='move').estimatedTokens,750)
  const draft=spawnSync(process.execPath,[cli,'adapt',root,dir,'--tasks'],{encoding:'utf8'})
  assert.equal(draft.status,2)
  assert.deepEqual(JSON.parse(draft.stdout),result.draft)
  assert.deepEqual(readFileSync(join(dir,'tasks.json')),before)
  set('tasks.json',result.draft)
  const board=plan(dir)
  assert.ok(board.ready.includes(result.leads[0].id))
  assert.ok(board.ready.includes('other'))
  assert.deepEqual(board.blocked,['move','verify'])
  assert.deepEqual(adapt(root,dir).draft,result.draft)
})

test('new consumers, stale memory and surviving mutants add investigation tasks',t=>{
  const {dir,root,set,settings,project}=setup(t)
  set('coordination.json',{...settings,requireReview:false})
  project('late.sql','SELECT desk_id FROM current_users')
  set('memory.json',{stale:[{id:'policy',sources:['service.js']}]})
  set('lab.json',{decision:'fail',mutations:{survived:1}})
  const result=adapt(root,dir)
  assert.ok(result.changed.includes('late.sql'))
  assert.equal(result.leads.length,3)
  assert.ok(result.affected.includes('verify'))
})
