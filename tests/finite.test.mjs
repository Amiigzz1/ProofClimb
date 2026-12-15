import test from 'node:test'
import assert from 'node:assert/strict'
import { branchCases, solveFinite } from '../skills/proofclimb/scripts/finite.mjs'

const values = [-3,-1,0,2,5]
const domains = {left:values,right:values}
const testRow = (op,value=1)=>({terms:{left:-3,right:2},op,value})

test('finite integer witnesses agree with exhaustive signed arithmetic including gaps',()=>{
  const ops = {'<':(x,y)=>x<y,'<=':(x,y)=>x<=y,'=':(x,y)=>x===y,
    '!=':(x,y)=>x!==y,'>=':(x,y)=>x>=y,'>':(x,y)=>x>y}
  for (const [op,accept] of Object.entries(ops)) for (let b=-16;b<=19;b++) {
    const expected = values.flatMap(left=>values.filter(right=>accept(-3*left+2*right,b)).map(right=>({left,right})))
    const report = solveFinite(domains,[testRow(op,b)])
    assert.equal(report.complete,true)
    assert.deepEqual(report.models,expected)
    assert.equal(report.decision,expected.length?'sat':'unsat')
  }
})

test('prune infeasible prefixes and separate an incomplete result from impossibility',()=>{
  const none = solveFinite(domains,[testRow('>',100)],{budget:1})
  assert.equal(none.decision,'unsat')
  assert.equal(none.pruned,1)
  const empty = solveFinite(domains,[testRow('>')],{budget:1})
  assert.equal(empty.decision,'unknown')
  assert.equal(empty.complete,false)
  const one = solveFinite(domains,[],{limit:1})
  assert.equal(one.decision,'sat')
  assert.equal(one.complete,false)
  assert.equal(solveFinite({x:[1]},[],{limit:1,budget:2}).complete,true)
})

test('enumerate feasible decision paths including distinct paths with identical outcomes',()=>{
  const rule = fork=>{
    if (fork(testRow('<'))) {
      if (fork(testRow('>'))) return 'impossible'
      return 'earlier'
    }
    return fork(testRow('=')) ? 'tie' : 'earlier'
  }
  const report = branchCases(domains,rule)
  assert.deepEqual(report,branchCases(domains,rule))
  assert.equal(report.complete,true)
  assert.equal(report.infeasible,1)
  assert.equal(report.cases.length,3)
  for (const {model:{left,right},result} of report.cases)
    assert.equal(result,2*right-3*left===1?'tie':'earlier')
  for (const config of [{limit:1},{budget:1}]) {
    const r = branchCases(domains,rule,config)
    assert.equal(r.complete,false)
    assert.ok(r.pending>0)
  }
})

test('reject unknown keys, unbounded arithmetic, bad deadlines and changing branch models',()=>{
  for (const bad of [{}, {x:[0,0]}, {x:[0.5]}, {x:[1000001]}, {x:[NaN]}, {x:new Array(2)}])
    assert.throws(()=>solveFinite(bad,[]))
  for (const c of [testRow('=='),testRow('>',Infinity),{...testRow('<'),terms:{x:1}},
    {...testRow('='),terms:{}},{...testRow('='),terms:{left:0}}])
    assert.throws(()=>solveFinite(domains,[c]))
  assert.throws(()=>solveFinite(domains,[],{budget:0}))
  assert.throws(()=>branchCases(domains,async()=>true))
  let n=0
  assert.throws(()=>branchCases(domains,f=>f(testRow('<',++n))?'early':'late'),/changed/)
  assert.throws(()=>branchCases(domains,f=>{for(let i=0;i<33;i++) f(testRow('='))}),/32/)
})
