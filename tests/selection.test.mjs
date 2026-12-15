import test from 'node:test'
import assert from 'node:assert/strict'
import { branchEvidence,selectChecks } from '../skills/proofclimb/scripts/selection.mjs'

const rev='7'.repeat(64)
const branches=(hit,miss)=>branchEvidence('coverage.py',rev,'desk.py',{executed_branches:hit,missing_branches:miss})
const report=(loc,counters=[1])=>branchEvidence('istanbul',rev,'desk.js',{branchMap:{x:{locations:loc}},b:{x:counters}})
test('branch arcs preserve exit destinations and reject contradictory observations',()=>{
  const first=branches([[1,2]],[[1,-1]])
  const next=branches([[1,-1]],[[1,2]])
  assert.deepEqual(first.hit,next.missing)
  assert.deepEqual(first.missing,next.hit)
  assert.throws(()=>branches([[1,2]],[[1,2]]))
  assert.throws(()=>branches([[1,0]],[]))
  assert.throws(()=>branches([],undefined))
})
test('distinct branch arms on one line retain identity across counter changes',()=>{
  const start={line:1,column:2},end={line:1,column:3}
  const loc={start,end}
  const a=report([loc,loc],[9,0])
  const b=report([{end,start},loc],[0,1])
  assert.deepEqual(a.hit,b.missing)
  assert.deepEqual(a.missing,b.hit)
  assert.notDeepEqual(a.hit,b.hit)
  for(const list of [[null],[loc,loc],[],[{start:end,end:start}],[{start,end:null}]])
    assert.throws(()=>report(list))
  assert.throws(()=>report([loc],[-1]))
  assert.throws(()=>branchEvidence('istanbul','short','a.js',{}))
})
const checks=[
  {id:'wide',cost:3,covers:['a','b','c','d'],depends:['prices']},
  {id:'first',cost:2,covers:['a','b','e'],depends:['stock']},
  {id:'last',cost:2,covers:['c','d','f'],depends:['tax']},
  {id:'smoke',cost:1,covers:[]}
]
test('hard requirements survive changed dependencies and absent dependency evidence',()=>{
  const plan=selectChecks(checks,{changed:['prices'],required:['last']})
  assert.deepEqual(plan.selected,['last','wide','smoke','first'])
  assert.equal(plan.decision,'covered')
  assert.throws(()=>selectChecks(checks,{changed:['prices'],budget:3}))
  assert.throws(()=>selectChecks(checks,{required:['absent']}))
  assert.throws(()=>selectChecks(checks,{required:['first','last'],limit:1,exact:true}))
})
test('never credits partial coverage or empty evidence as complete',()=>{
  const plan=selectChecks(checks,{covered:['b'],goals:['a','b','new'],budget:2})
  assert.deepEqual(plan.missing,['new'])
  assert.equal(plan.decision,'review')
  assert.equal(selectChecks(checks.slice(-1)).decision,'review')
  assert.equal(selectChecks(checks,{budget:1}).selected.length,0)
  assert.throws(()=>selectChecks([...checks,checks[0]]))
  assert.throws(()=>selectChecks(checks,{limit:0}))
  assert.throws(()=>selectChecks(checks,{budget:-1}))
  assert.throws(()=>selectChecks(Array.from({length:13},(_,i)=>({id:String(i),cost:1,covers:[]})),{exact:true}))
})
test('exact selection can avoid the greedy trap while keeping mandatory tests',()=>{
  const rows=checks.map(c=>({...c,cost:1}))
  assert.equal(selectChecks(rows).spent,3)
  const opt=selectChecks(rows,{exact:true})
  assert.equal(opt.spent,2)
  assert.deepEqual(opt.selected,['first','last'])
  assert.equal(selectChecks(rows,{exact:true,required:['smoke']}).spent,3)
})
test('small exact plans match independent enumeration under budgets and count limits',()=>{
  for(let n=0;n<80;n++) {
    const rows=Array.from({length:6},(_,i)=>({id:'r'+i,cost:(n+3*i)%7+1,
      covers:Array.from('abcde').filter((_,k)=>(n+i*3+k*2+i*k)%5<2)}))
    const options={limit:n%5+1,budget:1+n%13,goals:Array.from('abcde'),exact:true}
    const sets=Array.from({length:64},(_,mask)=>rows.filter((_,i)=>mask & 1<<i))
    const scored=sets.map(r=>[new Set(r.flatMap(x=>x.covers)).size,r.reduce((s,x)=>s+x.cost,0),r.length])
      .filter(r=>r[1]<=options.budget && r[2]<=options.limit).sort((a,b)=>b[0]-a[0] || a[1]-b[1] || a[2]-b[2])
    const result=selectChecks(rows,options)
    assert.deepEqual([5-result.missing.length,result.spent,result.selected.length],scored[0])
  }
})
