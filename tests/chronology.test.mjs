import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import { infer } from '../skills/proofclimb/scripts/infer.mjs'
import { generate } from '../skills/proofclimb/scripts/continuity.mjs'
import { chronologyPlan } from '../skills/proofclimb/scripts/chronology.mjs'
import { checkWorkflows } from '../skills/proofclimb/scripts/stateful.mjs'
import { workflowPlan } from '../skills/proofclimb/scripts/process-plan.mjs'
import { climbWorkflows } from '../skills/proofclimb/scripts/climb.mjs'
import { desks } from '../examples/continuity/desks.mjs'

const root=fileURLToPath(new URL('../examples/continuity/',import.meta.url))
const policy=JSON.parse(readFileSync(root+'transfer.json'))
const reference=desks('new')
const models={legacy:desks('old'),reference,variants:{control:desks('new'),regression:desks('misassigned')}}
const prepare=(p,keep)=>infer(root,p,{adapter:reference,keep,guided:{limit:12,budget:256}})
const report=prepare(policy,{maxPaths:280,maxActions:3200})
const plan=chronologyPlan(report,reference)

test('append transfer probes even with no cycle hints',()=>{
  assert(plan.chronology.added>0)
  const base=workflowPlan(report,{reference})
  assert.deepEqual(plan.paths.slice(0,base.paths.length),base.paths)
  assert.equal(plan.spent,plan.paths.reduce((n,p)=>n+p.steps.length+(p.lane==='fresh'?0:p.prefix.length),0))
  assert.equal(new Set(plan.paths.map(p=>p.id)).size,plan.paths.length)
})
test('a compact diagnostic plan without keep preserves original change examples',()=>{
  const plain=prepare(policy)
  const trial=chronologyPlan(plain,reference,{diagnostic:true})
  assert(trial.paths.some(p=>p.mutation==='original'))
  assert.deepEqual(checkWorkflows(trial,trial.pin,models).results.map(r=>r.decision),['survived','exposed'])
})
test('scalar setup tokens stay whole',()=>{
  const changed=structuredClone(policy)
  changed.explore.transfers[0].setup='stamp'
  const next=chronologyPlan(prepare(changed),reference)
  assert(next.paths.some(p=>p.mutation==='chronology-after-shift'&&p.prefix[0]==='stamp'))
})
test('a pre-existing climb remains a complete prefix',()=>{
  const options={seed:44,width:6,rounds:2}
  const initial=workflowPlan(report,{reference})
  const prior=climbWorkflows(initial,initial.pin,reference,options)
  const after=chronologyPlan(report,reference,{climb:options})
  assert.deepEqual(after.paths.slice(0,prior.paths.length),prior.paths)
  assert.equal(after.chronology.pin,prior.pin)
  assert.throws(()=>chronologyPlan(report,reference,{diagnostic:true,climb:options}))
})
test('preserve required cases and count omitted probes at a zero limit',()=>{
  const required=[{lane:'rebuild',prefix:['stamp','resume','stamp'],steps:['west','move','settle']}]
  const p=chronologyPlan(report,reference,{diagnostic:true,required,limit:0})
  assert.deepEqual(generate(report.policy).paths.slice(0,p.retained),p.paths.slice(0,p.retained))
  assert(p.paths.some(q=>q.mutation==='required'))
  assert(p.chronology.omitted>0)
  assert.equal(p.chronology.added,0)
  assert.throws(()=>chronologyPlan(report,reference,{limits:1}))
})
test('memoized evidence matches uncached evidence including every lane',()=>{
  for(const stopEarly of [true,false]) {
    const a=checkWorkflows(plan,plan.pin,models,{stopEarly})
    const b=checkWorkflows(plan,plan.pin,models,{stopEarly,memo:true})
    assert.deepEqual(a,b)
    assert.deepEqual(b.results.map(r=>r.decision),['survived','exposed'])
  }
})
test('observation reuse is local to one adapter and one invocation',()=>{
  const calls=[]
  for(const memo of [false,true,true]) {
    const app=desks('new')
    let n=0
    const counted={...app,observe:(...args)=>{n++;return app.observe(...args)}}
    const result=checkWorkflows(plan,plan.pin,{...models,variants:{counted}},{memo})
    assert.equal(result.results[0].decision,'survived')
    calls.push(n)
  }
  assert(calls[1]>0 && calls[1]<calls[0])
  assert.equal(calls[1],calls[2])
})
test('reject cache combinations with per-step callbacks',()=>{
  assert.throws(()=>checkWorkflows(plan,plan.pin,models,{memo:true,property:()=>true}))
  assert.throws(()=>checkWorkflows(plan,plan.pin,models,{memo:true,allow:()=>true}))
  assert.throws(()=>checkWorkflows(plan,plan.pin,models,{memo:1}))
})
