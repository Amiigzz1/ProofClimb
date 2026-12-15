import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { desks } from '../examples/continuity/desks.mjs'
import { infer } from '../skills/proofclimb/scripts/infer.mjs'
import { generate } from '../skills/proofclimb/scripts/continuity.mjs'
import { workflowPlan } from '../skills/proofclimb/scripts/process-plan.mjs'
import { checkWorkflows } from '../skills/proofclimb/scripts/stateful.mjs'
import { climbWorkflows } from '../skills/proofclimb/scripts/climb.mjs'
import { digest } from '../skills/proofclimb/scripts/progress.mjs'

const root=fileURLToPath(new URL('../examples/continuity/',import.meta.url))
const policy=JSON.parse(readFileSync(root+'transfer.json'))
const reference=desks('new')
const models={legacy:desks('old'),reference,variants:{healthy:desks('new'),bad:desks('misassigned')}}
const run=input=>infer(root,input,{adapter:reference,keep:{maxPaths:280,maxActions:4000},guided:{limit:10}})
const report=run(policy)
const plan=workflowPlan(report,{reference})
test('retain the entire original plan by default and replay the first divergence',()=>{
  const prior=generate(report.policy)
  assert.deepEqual(plan.paths.slice(0,plan.retained),prior.paths)
  const result=checkWorkflows(plan,plan.pin,models)
  assert.deepEqual(result.missing,[])
  assert.deepEqual(result.results.map(r=>r.decision),['survived','exposed'])
  assert.equal(result.checkpoints,result.results[0].checked)
  assert(result.results[1].checked<result.checkpoints)
  const all=checkWorkflows(plan,plan.pin,models,{stopEarly:false})
  assert.equal(all.results[1].checked,all.checkpoints)
  assert.deepEqual(all.results[1].witness,result.results[1].witness)
})
test('frozen pilot, plan and coverage cannot drift unnoticed',()=>{
  const edited=structuredClone(plan)
  edited.paths[0].steps.pop()
  assert.throws(()=>checkWorkflows(edited,plan.pin,models),/pin/)
  for(const field of ['pilot','guided'])assert.throws(()=>workflowPlan({...report,[field]:{}}),/unchanged/)
  assert.throws(()=>workflowPlan(report,{maxPaths:10}),/preserve/)
  assert.throws(()=>workflowPlan(report,{require:[]}))
})
test('never silently drop a required replay or its lane',()=>{
  const required=[{lane:'rebuild',prefix:['move','stamp','resume'],steps:['west','east','pause','move']}]
  const out=workflowPlan(report,{required})
  assert(out.paths.some(p=>p.mutation==='required' && p.lane==='rebuild'))
  assert.throws(()=>workflowPlan(report,{required,maxPaths:plan.retained}),/required/)
})
test('observe truncated event sets and reject unknown actions',()=>{
  const events=Array.from({length:30},(_,i)=>Array.from({length:i+1},(_,sequence)=>({
    caseId:String(i),action:'stamp',sequence}))).flat()
  assert.equal(workflowPlan(report,{events}).omitted['log-variants'],6)
  assert.throws(()=>workflowPlan(report,{events:[{caseId:'x',action:'unknown',sequence:1}]}))
})
test('the empty setup and a shifted long history are valid',()=>{
  const copy=structuredClone(policy)
  copy.explore.motifs=[{id:'credit',setup:[],cycle:['stamp','move'],handoff:['move'],reset:['resume'],undo:['pause'],readers:['east','west'],delays:['pause'],finish:['settle']}]
  copy.histories[0].prefix=Array(31).fill('open')
  copy.explore.retain=false
  copy.explore.maxActions=4000
  const long=workflowPlan(run(copy))
  assert(long.paths.some(p=>p.prefix.length>32))
  assert.equal(checkWorkflows(long,long.pin,models).results[0].decision,'survived')
})
test('missing coverage cannot certify an untested model',()=>{
  const result=checkWorkflows(plan,plan.pin,models,{allow:()=>false})
  assert.equal(result.skipped.length,plan.paths.length)
  assert(result.results.every(r=>r.decision==='review'))
  assert.throws(()=>checkWorkflows(plan,plan.pin,models,{allow:()=>1}))
  assert.throws(()=>checkWorkflows(plan,plan.pin,models,{property:()=>false}),/Reference/)
})
test('a property catches a silent state change independent of observed output',()=>{
  const app={initial:()=>({n:0}),step:(s,a)=>({state:{n:s.n+1},effect:a}),observe:()=>({ledger:[]})}
  const fault={...app,step:()=>({state:{n:-1},effect:null})}
  const example={checks:{ledger:'preserve'},paths:[{id:'z',lane:'fresh',prefix:[],steps:['post']}]}
  const pin=digest(example)
  const x=checkWorkflows({...example,pin},pin,{legacy:app,reference:app,variants:{fault}},
    {property:({state})=>state.n>=0})
  assert(x.results[0].witness.property)
  assert.deepEqual(x.results[0].witness.fields,[])
})
test('a non-repeatable disagreement cannot become a witness',()=>{
  const app=desks('new')
  let n=0
  const fault={...app,observe:(s,e)=>({...app.observe(s,e),payout:++n})}
  assert.throws(()=>checkWorkflows(plan,plan.pin,{...models,variants:{fault}}),/Unstable/)
})
test('climb is repeatable, bounded and append only',()=>{
  const config={seed:15,width:8,rounds:3}
  const x=climbWorkflows(plan,plan.pin,reference,config)
  assert.deepEqual(x,climbWorkflows(plan,plan.pin,reference,config))
  assert.deepEqual(x.paths.slice(0,plan.paths.length),plan.paths)
  assert(x.paths.length>plan.paths.length && x.paths.length<=plan.paths.length+24)
  assert(x.search.history.every(r=>r.novel>=r.added))
  assert.equal(checkWorkflows(x,x.pin,models).results[1].decision,'exposed')
  assert.throws(()=>climbWorkflows(plan,'drift',reference))
  assert.throws(()=>climbWorkflows(plan,plan.pin,reference,{maxActions:2}))
})
test('distinguish plan limit, probe limit and plateau',()=>{
  const tight=climbWorkflows(plan,plan.pin,reference,{maxPaths:plan.paths.length})
  assert.equal(tight.search.reason,'plan-limit')
  assert.equal(climbWorkflows(plan,plan.pin,reference,{budget:1}).search.reason,'probe-limit')
  const one={paths:[{lane:'fresh',steps:['stamp','stamp'],prefix:[]}],spent:2}
  const constant={...reference,observe:()=>({same:0})}
  const stop=climbWorkflows({...one,pin:digest(one)},digest(one),constant,{patience:1})
  assert.equal(stop.search.reason,'plateau')
  assert.equal(stop.search.history.length,1)
})
