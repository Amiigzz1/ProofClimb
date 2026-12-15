import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { infer } from '../skills/proofclimb/scripts/infer.mjs'
import { generate } from '../skills/proofclimb/scripts/continuity.mjs'
import { desks } from '../examples/continuity/desks.mjs'

const root = fileURLToPath(new URL('../examples/continuity/',import.meta.url))
const template = JSON.parse(readFileSync(new URL('../examples/continuity/transfer.json',import.meta.url)))
const adapter = desks('new')
const keep = {maxPaths:280,maxActions:2400}
const temporal = {depth:12,budget:512,traces:[['stamp','settle','stamp','settle']]}
const base = {version:2,files:['desks.mjs'],rollback:true,checks:template.checks,
  histories:[{id:'boot',prefix:['open'],steps:['stamp','move','stamp'],alternatives:{}}],
  explore:{seed:9,actions:['open','stamp','move','settle'],transfers:[],maxPaths:4,maxActions:16,retain:false}}

test('a retained prefix reaches a goal even when the shortest proposed prefix did not fit',()=>{
  const goal = {id:'credit',test:({after})=>after.credit.some(Boolean)}
  const options = {...temporal,goals:[goal]}
  const retained = structuredClone(base)
  retained.histories[0].steps = ['move','stamp','open']
  retained.explore.maxActions = 24
  const result = infer(root,retained,{adapter,keep:{maxPaths:4,maxActions:24},temporal:options})
  assert.equal(result.selected,0)
  assert.equal(result.decision,'proposed')
  assert.deepEqual(result.temporal.targets[0].path,['stamp'])
  assert.deepEqual(result.milestones,[{id:'credit',step:3,selected:'g0.fresh'}])
  assert.deepEqual(generate(result.policy).paths,generate(retained).paths)
})

test('a hit outside a full retained plan or beyond the bounded walk is never credited',()=>{
  for (const [test,found] of [[({action})=>action==='settle',true],[()=>false,false]]) {
    const result = infer(root,base,{adapter,keep:{maxPaths:4,maxActions:16},
      temporal:{...temporal,goals:[{id:'pay',test}]}})
    assert.equal(result.decision,'review')
    assert.equal(Boolean(result.temporal.targets[0].path),found)
    assert.equal(result.milestones[0].selected,null)
    assert.match(result.reason,/goal/)
  }
})

test('inspect a transition to a previously visited state before suppressing duplicate expansion',()=>{
  const app = {...adapter,step(s,action) {
    const x = adapter.step(s,action)
    x.state.events = []
    return x
  }}
  const test = ({action,before,after})=>action==='move' && before.desk==='east' && after.desk==='west'
  const report = infer(root,base,{adapter:app,keep,temporal:{...temporal,goals:[{id:'return',test}]}})
  assert.ok(report.temporal.duplicates>0)
  assert.equal(report.milestones[0].step,2)
  const path = generate(report.policy).paths.find(p=>p.id===report.milestones[0].selected)
  assert.deepEqual(path.steps.slice(0,2),['move','move'])
})

test('repeatable bounded planning mines distinct cases and preserves prior paths',()=>{
  const options = {adapter,keep,temporal,search:{depth:8,budget:64}}
  const original = structuredClone(template)
  const r = infer(root,template,options)
  assert.equal(r.decision,'proposed')
  assert.deepEqual(r,infer(root,template,options))
  assert.deepEqual(template,original)
  assert.deepEqual(generate(r.policy).paths.slice(0,160),generate(template).paths)
  assert.equal(r.temporal.executions,2)
  assert.ok(r.temporal.transitions<=temporal.budget && r.temporal.deepest<=temporal.depth)
  assert.ok(r.temporal.patterns.some(p=>p.repeats===2 && p.steps.join(' ')==='stamp settle'))
  assert.ok(r.tests.some(p=>p.rule==='recur'))
  for (const budget of [1,2,5,67]) {
    const {temporal:t} = infer(root,base,{adapter,keep,temporal:{...temporal,budget}})
    assert.ok(t.transitions<=budget && t.deepest<=temporal.depth)
  }
})

test('fail before model calls on invalid temporal configuration, and reject non-boolean predicates',()=>{
  const off = {...adapter,initial:()=>assert.fail('unexpected call')}
  const g = {id:'a',test:()=>true}
  for (const bad of [{budget:0},{depth:33},{other:0},{goals:[g,g]},{goals:[{...g,test:5}]},
    {traces:[['unknown']]},{traces:[new Array(4)]},{traces:[Array(65).fill('open')]}])
    assert.throws(()=>infer(root,base,{adapter:off,temporal:{...temporal,...bad}}),/temporal|trace|goals/)
  assert.throws(()=>infer(root,base,{temporal}),/trusted/)
  assert.throws(()=>infer(root,base,{adapter,temporal:{...temporal,goals:[{...g,test:()=>1}]}}),/boolean/)
})

test('a non-repeatable temporal callback invalidates the study and cannot edit model state',()=>{
  let n = 0
  const goal = {id:'unstable',test:({after})=>{ after.credit = null; return ++n===1 }}
  assert.throws(()=>infer(root,base,{adapter,temporal:{...temporal,goals:[goal]}}),/Unstable temporal/)
})

test('discover a new counter effect on a later cycle and try correction after a separate edit',()=>{
  const testPolicy = {...base,histories:[{id:'open',prefix:['stamp'],steps:['settle','tick'],alternatives:{}}],
    explore:{...base.explore,actions:['stamp','settle','tick','skip','adjust','cancel']}}
  const model = {
    initial:()=>({day:0,open:false,paid:0,fee:0,ledger:[],pending:false}),
    step(s,action) {
      if (action==='tick' || action==='skip') s.day+=action==='tick'?1:2
      if (action==='adjust') s.fee+=10
      if (action==='stamp') s.open=true
      if (action==='settle' && s.open) {
        s.open=false
        s.pending=true
        if (++s.paid%4===0) s.fee++
      }
      if (action==='cancel' && s.pending) {
        if (s.paid%4===0) s.fee--
        s.paid--
        s.pending=false
      }
      s.ledger.push(action)
      return {state:s,effect:action}
    },
    log:s=>s.ledger,
    observe:s=>({desk:s.day,paused:s.pending,credit:s.fee,payout:s.paid})
  }
  const r = infer(root,testPolicy,{adapter:model,keep,temporal:{budget:1500,depth:24}})
  const plan = generate(r.policy)
  const sample = plan.paths.find(p=>p.lane==='fresh' && p.mutation==='infer-boundary-undo')
  assert.ok(sample)
  assert.deepEqual(sample.steps.slice(-2),['adjust','cancel'])
  const final = sample.steps.reduce((s,t)=>model.step(s,t).state,model.initial())
  assert.equal(final.paid,3)
  assert.equal(final.fee,10)
  assert.ok(r.temporal.transitions<=1500)
})
