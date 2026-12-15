import test from 'node:test'
import assert from 'node:assert/strict'
import { judge } from '../skills/proofclimb/scripts/judge.mjs'

const row=(right='east',left='west')=>({
  id:'movement',observations:{left,right,repeatLeft:left,repeatRight:right,control:true,
    scope:'transfer.assignment',origin:'dispatch',revision:'v3'},
  rules:[{scope:'transfer.assignment',id:'owner',origin:'handbook',
    authority:'documented',revision:'v3',source:'Team guide, section 2',relation:'expected',expected:'east'}]
})
const evaluate=r=>judge([r]).cases[0]

test('explicit outcomes support exactly the intended change',()=>{
  assert.equal(evaluate(row()).status,'intended')
  assert.equal(evaluate(row('east','east')).status,'supported')
  assert.equal(evaluate(row('north')).status,'regression')
  assert.equal(evaluate(row('west')).status,'regression')
})
test('a difference needs a precise independent rule',()=>{
  for(const edit of [{revision:'v1'},{authority:'learned'},{authority:'implementation'},
    {origin:'dispatch'},{scope:'transfer.history'}]) {
    const r=row()
    Object.assign(r.rules[0],edit)
    const c=evaluate(r)
    assert.equal(c.status,'review')
    assert.equal(c.ignored.length,1)
    assert.deepEqual(c.applied,[])
  }
})
test('a repeat discrepancy or failed control cannot confirm behavior',()=>{
  for(const edit of [{control:false},{repeatLeft:false},{repeatRight:'unknown'}]) {
    const r=row()
    Object.assign(r.observations,edit)
    assert.equal(evaluate(r).status,'review')
  }
})
test('broad change alone is insufficient and contradictions stay open',()=>{
  const r=row()
  const {expected,...rest}=r.rules[0]
  const different={...rest,id:'change',relation:'different'}
  r.rules=[different]
  assert.equal(evaluate(r).reason,'unspecified-difference')
  r.rules.push({...rest,relation:'equal'})
  assert.equal(evaluate(r).reason,'policy-conflict')
  r.rules=[{...rest,relation:'equal'}]
  assert.equal(evaluate(r).status,'regression')
})
test('conflict outranks apparent agreement',()=>{
  const r=row()
  r.rules.push({...r.rules[0],id:'override',authority:'approved',expected:'west'})
  assert.equal(evaluate(r).reason,'policy-conflict')
  r.rules.reverse()
  assert.equal(evaluate(r).reason,'policy-conflict')
})
test('structured decisions preserve type and order',()=>{
  const r=row({value:[1,2],status:false})
  r.rules[0].expected={status:false,value:[1,2]}
  assert.equal(evaluate(r).status,'intended')
  r.rules[0].expected.value.reverse()
  assert.equal(evaluate(r).status,'regression')
  r.rules[0].expected.value=['1',2]
  assert.equal(evaluate(r).status,'regression')
})
test('missing evidence and duplicated IDs cannot certify a release',()=>{
  const r=row()
  assert.throws(()=>judge([]))
  assert.throws(()=>judge([row(),row()]))
  r.rules.push(r.rules[0])
  assert.throws(()=>evaluate(r))
  r.rules=[]
  assert.equal(evaluate(r).status,'review')
  delete r.observations.repeatLeft
  assert.throws(()=>evaluate(r))
  assert.throws(()=>evaluate(row(NaN)))
})
test('report review alongside a contract mismatch without discarding either',()=>{
  const r=row(false)
  const other={...row(),id:'other',rules:[]}
  const batch=judge([r,other])
  assert.equal(batch.decision,'mismatch')
  assert.deepEqual(batch.counts,{review:1,supported:0,regression:1,intended:0})
})
