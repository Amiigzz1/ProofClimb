import test from 'node:test'
import assert from 'node:assert/strict'
import { auditHistory, linkEvents } from '../skills/proofclimb/scripts/history-audit.mjs'
import { inferPriority } from '../skills/proofclimb/scripts/priority.mjs'

const log=[3,4,1,6].map((amount,i)=>({stream:'ledger',version:i+1,id:'row-'+i,amount}))
const sum={initial:()=>0,apply:(n,e)=>n+e.amount}
const cut=(version,state)=>({stream:'ledger',version,state})

test('compare every checkpoint including the cut, without double-counting the last applied event',()=>{
  const result=auditHistory(log,sum,[cut(0,0),cut(2,7),cut(4,14)])
  assert.equal(result.decision,'matched')
  assert.equal(result.cuts,3)
  assert.deepEqual(auditHistory(log,sum,[cut(1,0)]).failures,[{cut:1,first:1}])
  assert.equal(auditHistory(log,sum).decision,'review')
})
test('a plausible total can hide a bad cursor until the next event',()=>{
  const model={initial:()=>({n:0,ok:true}),apply:(s,e)=>({n:s.ok?s.n+e.amount:s.n,ok:true}),project:s=>s.n}
  const result=auditHistory(log,model,[cut(2,{n:7,ok:false})])
  assert.deepEqual(result.failures,[{cut:2,first:3}])
})
test('a later reset cannot conceal an intermediate mismatch',()=>{
  const model={initial:()=>0,apply:(n,e)=>e.version===4?0:n+e.amount}
  const a=auditHistory(log,model,[cut(2,7)])
  const b=auditHistory(log,model,[cut(2,8)])
  assert.equal(a.final,b.final)
  assert.notEqual(a.pin,b.pin)
  assert.equal(b.decision,'different')
})
test('detect gaps, duplicate identities, mixed streams and future checkpoints',()=>{
  for(const bad of [{version:2},{id:'row-1'},{stream:'other'}])
    assert.throws(()=>auditHistory([{...log[0],...bad},...log.slice(1)],sum))
  assert.throws(()=>auditHistory(log,sum,[cut(5,7)]))
  assert.throws(()=>auditHistory(log,sum,[cut(0,0),cut(0,0)]))
})
test('unstable and asynchronous projections cannot certify a checkpoint',()=>{
  let i=0
  assert.throws(()=>auditHistory(log,{...sum,project:()=>++i},[cut(1,3)]),/repeatable/)
  assert.throws(()=>auditHistory(log,{...sum,apply:async()=>3},[cut(1,3)]))
})
const events=(items)=>items.map(([time,action,key='a'],sequence)=>({time,action,key,sequence}))
const policy={open:'start',close:'finish',cancel:'stop',within:5}
test('a gap of many unrelated records cannot move a deadline or change a key',()=>{
  const stream=events([[1,'start'],[2,'start','b'],...Array(80).fill([3,'other']),[6,'finish'],[6,'stop','b']])
  const r=linkEvents(stream,policy)
  assert.deepEqual(r.matches,[[0,82]])
  assert.deepEqual(r.cancelled,[[1,83]])
  assert.equal(r.decision,'satisfied')
})
test('watermark closes an inclusive window and cannot precede the final event',()=>{
  const stream=events([[3,'start']])
  assert.deepEqual(linkEvents(stream,{...policy,watermark:8}).expired,[0])
  assert.deepEqual(linkEvents(stream,{...policy,watermark:7}).pending,[0])
  assert.equal(linkEvents(events([[3,'start'],[8,'finish']]),policy).decision,'satisfied')
  assert.equal(linkEvents(events([[3,'start'],[9,'finish']]),policy).decision,'violated')
  assert.throws(()=>linkEvents(stream,{...policy,watermark:2}))
})
test('resolve repeated obligations by an explicit consume rule',()=>{
  const stream=events([[1,'start'],[1,'start'],[3,'finish']])
  assert.deepEqual(linkEvents(stream,policy).pending,[1])
  assert.deepEqual(linkEvents(stream,{...policy,consume:'last'}).pending,[0])
  assert.deepEqual(linkEvents(stream,{...policy,consume:'all'}).matches,[[0,2],[1,2]])
  assert.throws(()=>linkEvents(stream,{...policy,consume:'latest'}))
})
test('preserve unanswered questions and unmatched completions',()=>{
  assert.equal(linkEvents(events([[0,'other']]),policy).decision,'review')
  assert.equal(linkEvents(events([[0,'start']]),policy).decision,'review')
  assert.deepEqual(linkEvents(events([[0,'finish','b'],[1,'start']]),policy).unmatched,[0])
  assert.throws(()=>linkEvents(events([[5,'start'],[3,'finish']]),policy))
  assert.throws(()=>linkEvents(events([[2,'start']]),{...policy,within:Number.MAX_SAFE_INTEGER}))
})
test('infer mixed directions only when the tie is observed',()=>{
  const rows=[{priority:2,n:1},{priority:2,n:3},{priority:1,n:2}]
  const a=inferPriority([rows],['n','priority'])
  assert.equal(a.decision,'inferred')
  assert.deepEqual(a.candidates,[[{field:'priority',order:'desc'},{field:'n',order:'asc'}]])
  assert.equal(inferPriority([rows,[...rows].reverse()],['n','priority']).decision,'conflict')
})
test('correlation and ties cannot establish a unique precedence',()=>{
  const a={n:1,k:1},b={n:2,k:1},c={n:3,k:2}
  assert.equal(inferPriority([[a,b,c]],['n','k']).decision,'ambiguous')
  assert.equal(inferPriority([[a,a]],['k']).decision,'review')
  assert.equal(inferPriority([[a,b,b]],['n']).decision,'ambiguous')
  for(const v of [null,'3',{}])assert.throws(()=>inferPriority([[a,{n:v}]],['n']))
})
