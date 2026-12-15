import test from 'node:test'
import assert from 'node:assert/strict'
import { studyPin, exploreEvidence } from '../skills/proofclimb/scripts/adaptive.mjs'
import { digest } from '../skills/proofclimb/scripts/progress.mjs'

const rev=digest('sample adapter and settings')
const pair=n=>({left:n,right:n,features:['number']})
const study=(observe=pair,n=128,id='copy',units=1)=>({id,source:'copy contract',claim:'unchanged',
  observe,inputs:Array.from({length:n},(_,i)=>i),units})
const run=(jobs,limits={})=>exploreEvidence(jobs,rev,studyPin(jobs,rev,limits),limits)

test('a finite sample can agree without a reference or expected defect total',()=>{
  const r=run([study(pair,8)])
  assert.equal(r.decision,'sample-agreed')
  assert.equal(r.spent,16)
  assert.equal(r.results[0].reason,'exhausted')
  assert.equal(r.results[0].remaining,0)
})
test('adaptive sampling restarts on low gain and reports every omission',()=>{
  const r=run([study()])
  const x=r.results[0]
  assert.equal(r.decision,'review')
  assert.equal(x.reason,'low-yield')
  assert.equal(x.checked,36)
  assert.equal(x.remaining,92)
  assert.equal(new Set(x.records.map(k=>k.index)).size,x.checked)
  assert.equal(x.history[1].decision,'restart')
  assert.equal(run([study()]).receipt,r.receipt)
  assert.equal(run([study()],{mode:'fixed'}).results[0].checked,128)
})
test('restart challenges the far boundary and expands after a reproducible mismatch',()=>{
  const j=study(n=>({...pair(n),right:n===127?0:n}))
  const a=run([j],{seed:82,restarts:0}),b=run([j],{seed:82})
  assert.equal(a.results[0].different,0)
  assert.equal(b.results[0].different,1)
  assert.equal(b.results[0].first,127)
  assert.equal(b.results[0].history[2].decision,'expand')
  assert.equal(b.results[0].records.find(x=>x.index===127).status,'different')
  assert.equal(b.decision,'review')
  assert.equal(b.results[0].checked,128)
  assert.equal(b.results[0].followup.accepted,true)
  const c=run([j],{seed:82,maxUnits:100})
  assert.equal(c.results[0].followup.accepted,false)
  assert.equal(c.results[0].reason,'low-yield')
  assert.ok(c.spent<=100)
  const sample=run([j],{seed:82,completeDisputes:false})
  assert.equal(sample.results[0].followup,null)
  assert.equal(sample.results[0].remaining,84)
})
test('non-repeatable observations and features cannot earn evidence',()=>{
  for(const observe of [(()=>{let i=0;return ()=>pair(++i)})(),
    (()=>{let n=0;return v=>({...pair(v),features:[String(++n)]})})()]) {
    const r=run([study(observe)]).results[0]
    assert.equal(r.reason,'unstable')
    assert.equal(r.checked,0)
    assert.equal(r.different,0)
  }
})
test('a bad control blocks its own study and never counts as a finding',()=>{
  const [x,y]=run([study(n=>({...pair(n),right:2})),study(pair,6,'sibling')]).results
  assert.equal(x.reason,'control-failed')
  assert.equal(x.different,0)
  assert.equal(x.calls,2)
  assert.equal(y.reason,'exhausted')
})
test('measured unit cost affects both selection and the decision to stop',()=>{
  const observe=n=>({...pair(n),features:['class-'+n]})
  const r=run([study(observe,80,'cheap'),study(observe,80,'slow',10)],
    {maxUnits:5000,minYield:0.2,restarts:0})
  const [a,b]=r.results
  assert.equal(a.reason,'exhausted')
  assert.equal(b.reason,'low-yield')
  assert.equal(b.units,b.calls*10)
  assert.equal(a.history[0].rate,0.5)
  assert.equal(b.history[0].rate,0.05)
  assert.equal(r.spent,a.units+b.units)
})
test('reserve a full repeat and do not strand cheaper remaining work',()=>{
  const r=run([study(pair,6,'rare',6),study(pair,6,'common')],{maxUnits:11})
  assert.equal(r.results[0].calls,0)
  assert.equal(r.results[1].checked,5)
  assert.equal(r.spent,10)
  assert.ok(r.results.every(x=>x.reason==='unit-limit'))
})
test('interruption between calls does not accept partial evidence',()=>{
  const [x]=run([study(n=>{const start=performance.now();while(performance.now()-start<8){}return pair(n)},8)],
    {maxMs:2}).results
  assert.equal(x.reason,'time-limit')
  assert.equal(x.checked,0)
  assert.ok(x.calls<=1)
})
test('evidence rate can reprioritize a relation without starving the others',()=>{
  const r=run([study(pair,32,'a'),study(n=>({...pair(n),features:[String(n)]}),32,'b')],
    {warmup:1,patience:8,batch:2,maxUnits:40})
  const [a,b]=r.results
  assert.equal(a.records[0].order,0)
  assert.equal(b.records[0].order,1)
  assert.ok(b.records[6].order<a.records[6].order)
  assert.ok(a.checked>=8)
})
test('use remaining budget on the cheapest complete dispute first',()=>{
  const observe=n=>({...pair(n),right:n>=4?n+1:n})
  const r=run([study(observe,128,'long'),study(observe,60,'short')],{maxUnits:220})
  assert.equal(r.results[0].followup.accepted,false)
  assert.equal(r.results[1].reason,'exhausted')
  assert.equal(r.results[1].followup.accepted,true)
  assert.equal(r.results[1].different,56)
  assert.equal(r.results[0].remaining,84)
  assert.ok(r.spent<=220)
})
test('errors, missing fields and lossy JSON are not changed behavior',()=>{
  for(const f of [()=>{throw Error('private marker')},()=>({...pair(0),right:undefined}),
    ()=>({left:null,features:['ok']}),()=>pair(NaN),()=>pair(-0),()=>({...pair(1),features:[]})]) {
    const r=run([study(f)])
    assert.equal(r.results[0].reason,'adapter-error')
    assert.equal(r.results[0].different,0)
    assert.ok(!JSON.stringify(r).includes('private marker'))
  }
})
test('input mutations stay local and object field order is immaterial',()=>{
  const j=study(o=>{o.v++;return {left:{a:0,b:o.v},right:{b:o.v,a:0},features:['x']}},8)
  j.inputs=j.inputs.map(v=>({v}))
  assert.equal(run([j]).decision,'sample-agreed')
  assert.equal(j.inputs[0].v,0)
})
test('accept no unknown options or target labels, changed inputs or budget drift',()=>{
  const j=study()
  const pin=studyPin([j],rev)
  for(const x of [{maxUnits:0},{warmup:0},{patience:NaN},{batch:65},{minYield:2},{expectedCount:1}])
    assert.throws(()=>studyPin([j],rev,x))
  assert.throws(()=>studyPin([j],'unchecked'))
  assert.throws(()=>studyPin([j,j],rev))
  assert.throws(()=>studyPin([{...j,reference:pair}],rev))
  assert.throws(()=>exploreEvidence([j],rev,pin,{mode:'fixed'}))
  assert.throws(()=>exploreEvidence([j],digest('drift'),pin))
  j.inputs.reverse()
  assert.throws(()=>exploreEvidence([j],rev,pin))
  j.inputs[0]=j.inputs[1]
  assert.throws(()=>studyPin([j],rev))
})
