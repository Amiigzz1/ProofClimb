import test from 'node:test'
import assert from 'node:assert/strict'
import { checkModel } from '../skills/proofclimb/scripts/model.mjs'

const stock = (bad=false)=>({
  actions:['take','reset','return'], initial:()=>({stock:2}),
  step:(s,t)=>{
    if (t==='take' && s.stock) s.stock--
    if (t==='reset') s.stock=2
    if (t==='return' && s.stock<2) s.stock+=bad ? 2 : 1
    return s
  },
  invariant:s=>s.stock<=2
})

test('exhausts reachable states and replays a shortest violating path',()=>{
  const good = checkModel(stock())
  assert.equal(good.decision,'satisfied')
  assert.equal(good.states,3)
  assert.equal(good.transitions,9)
  assert.equal(good.executions,2)
  const faulty = checkModel(stock(true))
  assert.equal(faulty.decision,'violated')
  assert.deepEqual(faulty.witness,['take','return'])
  assert.deepEqual(faulty,checkModel(stock(true)))
  assert.deepEqual(checkModel({...stock(),invariant:()=>false}).witness,[])
})
test('checks edges into known states and separates opposite verdicts',()=>{
  const loop={initial:()=>0,actions:['read'],step:x=>x,invariant:()=>true}
  const yes=checkModel({...loop,edge:()=>true})
  const no=checkModel({...loop,edge:()=>false})
  assert.equal(yes.decision,'satisfied')
  assert.equal(no.reason,'edge')
  assert.deepEqual(no.witness,['read'])
  assert.notEqual(yes.pin,no.pin)
})
test('bounds cannot certify unseen states',()=>{
  for (const [k,v] of [['depth',1],['budget',8]]) {
    const r=checkModel(stock(),{[k]:v})
    assert.equal(r.decision,'review')
    assert.equal(r.reason,k)
  }
  assert.equal(checkModel(stock(),{budget:9}).decision,'satisfied')
  assert.equal(checkModel(stock(true),{depth:2}).decision,'violated')
})
test('rejects unstable or invalid models',()=>{
  let n=0
  assert.throws(()=>checkModel({...stock(),initial:()=>({stock:++n})}),/replay/)
  for (const patch of [{step:()=>NaN},{actions:['take','take']},{invariant:()=>0},{edge:async()=>true},{step:()=>undefined}])
    assert.throws(()=>checkModel({...stock(),...patch}))
  for (const options of [{depth:0},{depth:65},{budget:0},{budget:1.2},{steps:2}])
    assert.throws(()=>checkModel(stock(),options))
})
test('matches independent reachability for every two-action system over three states',()=>{
  for (let code=0;code<729;code++) {
    const arcs=Array.from({length:6},(_,i)=>Math.floor(code/(3**i))%3)
    let expected=new Set([0])
    for (let i=0;i<3;i++) expected=new Set([...expected,...[...expected].flatMap(x=>arcs.slice(x*2,x*2+2))])
    const r=checkModel({initial:()=>0,actions:['a','b'],step:(x,t)=>arcs[x*2+Number(t==='b')],invariant:()=>true})
    assert.equal(r.states,expected.size)
    assert.equal(r.decision,'satisfied')
  }
})
