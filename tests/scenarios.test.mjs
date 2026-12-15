import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { infer } from '../skills/proofclimb/scripts/infer.mjs'
import { generate } from '../skills/proofclimb/scripts/continuity.mjs'
import { desks } from '../examples/continuity/desks.mjs'
import { replaySchedule } from '../skills/proofclimb/scripts/schedules.mjs'

const root = fileURLToPath(new URL('../examples/continuity/',import.meta.url))
const policy = JSON.parse(readFileSync(new URL('../examples/continuity/transfer.json',import.meta.url)))
const keep = {maxPaths:280,maxActions:2400}
const adapter = desks('new')
const actors = {write:['stamp','settle'],transfer:['move','east']}
const before = [[['write',0],['transfer',0]]]
const scenarios = {actors,before}

test('explicit precedences map to verified fresh cases and retained controls',()=>{
  const original = generate(policy)
  const result = infer(root,policy,{adapter,keep,scenarios})
  assert.equal(result.decision,'proposed')
  const plan = generate(result.policy)
  assert.deepEqual(plan.paths.slice(0,160),original.paths)
  assert.equal(result.orders.length,3)
  for (const {selected,...order} of result.orders) {
    assert.ok(selected)
    const path = plan.paths.find(p=>p.id===selected)
    assert.equal(path.lane,'fresh')
    assert.deepEqual(path.steps.slice(0,4),replaySchedule(actors,order,{before}).steps)
    assert.ok(order.steps.indexOf('stamp')<order.steps.indexOf('move'))
  }
})

test('a full plan can retain an existing order but cannot credit a missing one',()=>{
  const single = {...policy,histories:[{id:'carry',prefix:['open'],steps:['stamp','move'],alternatives:{}}],
    explore:{...policy.explore,transfers:[],retain:false,maxActions:12,maxPaths:4}}
  const fixed = {maxPaths:4,maxActions:12}
  const result = list=>infer(root,single,{adapter,keep:fixed,scenarios:{actors:{first:list}}})
  const retained = result(['open','stamp'])
  assert.equal(retained.orders[0].selected,'g0.fresh')
  assert.equal(retained.decision,'proposed')
  const absent = result(['move','stamp'])
  assert.equal(absent.orders[0].selected,null)
  assert.equal(absent.decision,'review')
  assert.match(absent.reason,/actor order/)
})

test('malformed schedules cannot trigger pilot execution',()=>{
  const off = {...adapter,initial(){throw Error('unexpected execution')}}
  for (const bad of [{limit:0},{unknown:1},{before},{actors:{first:['open','open']}},
    {actors:{first:['unknown','move']}},{actors,before:[[['write',1],['write',0]]]}])
    assert.throws(()=>infer(root,policy,{adapter:off,scenarios:bad}),/scenario|actor|event|constraint/i)
  assert.throws(()=>infer(root,policy,{scenarios}),/trusted/)
})

test('time cuts and handoffs are repeatable and cannot alter the existing temporal plan',()=>{
  const input = {...policy,explore:{...policy.explore,actions:[...policy.explore.actions,'advance','fast']}}
  const app = {...adapter,initial:()=>({...adapter.initial(),day:0}),
    step(s,a) {
      if (a==='advance') s.day++
      if (a==='fast') s.day+=2
      return adapter.step(s,a)
    }}
  const prior = infer(root,input,{adapter:app,temporal:{depth:8,budget:100}})
  const options = {adapter:app,keep,scenarios:{limit:20}}
  const r = infer(root,prior.policy,options)
  assert.deepEqual(r,infer(root,prior.policy,options))
  assert.deepEqual(generate(r.policy).paths.slice(0,160),generate(prior.policy).paths)
  assert.ok(r.scenarios.visited>0)
  assert.ok(r.tests.some(t=>t.rule==='split-clock'))
  assert.ok(r.tests.some(t=>t.rule==='due'))
})
