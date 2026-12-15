import test from 'node:test'
import assert from 'node:assert/strict'
import { mineProcess, replayProcess } from '../skills/proofclimb/scripts/process.mjs'

const item = id=>({type:'item',id})
const event = (id,action,...objects)=>({id,action,objects})
const trace = (steps,id='a')=>steps.map((action,i)=>event(id+i,action,item(id)))

test('shared event pairs, repeated transitions and distinct objects have separate weights',()=>{
  const a = item('1'), b = item('2'), owner = {type:'owner',id:'1'}
  const log = [
    event('a','open',a,b,owner),
    event('b','pause',owner),
    event('c','close',a,b,owner),
    event('d','open',a),
    event('e','close',a)
  ]
  const copy = structuredClone(log)
  const r = mineProcess(log)
  assert.deepEqual([r.events,r.objects,r.links],[5,3,9])
  assert.deepEqual(r.edges[0],{type:'item',from:'open',to:'close',count:3,pairs:2,
    support:2,sample:['a','c']})
  assert.deepEqual(r.edges.filter(e=>e.type==='owner').map(e=>e.sample),[['a','b'],['b','c']])
  assert.deepEqual(r.conflicts,[{type:'item',from:'close',to:'open',forward:['c','d'],reverse:['a','c']}])
  assert.deepEqual(r.starts[0],{type:'item',action:'open',count:2,sample:'a'})
  assert.deepEqual(r.ends[0],{type:'item',action:'close',count:2,sample:'e'})
  assert.deepEqual(log,copy)
  assert.deepEqual(mineProcess(log),r)
})

test('a new full path can use only familiar edges, starts and ends',()=>{
  const ref = [...trace(['a','b','c']),...trace(['d','b','e'],'b')]
  const next = [...ref,...trace(['a','b','e'],'x')]
  const result = replayProcess(ref,next)
  assert.equal(result.decision,'review')
  assert.equal(result.total,1)
  assert.deepEqual(result.deviations,[{group:'variants',type:'item',
    steps:['a','b','e'],count:1,sample:'x'}])
  const renamed = trace(['a','b','c'],'z')
  assert.equal(replayProcess(ref,[...renamed,...ref]).decision,'observed')
  const partial = replayProcess(ref,renamed)
  assert.equal(partial.total,0)
  assert.equal(partial.missing.variants,1)
  assert.equal(partial.decision,'review')
})

test('splitting a joint action is visible even when per-object paths match',()=>{
  const shared = [event('x','post',item('l'),item('r'))]
  const split = [event('y','post',item('l')),event('z','post',item('r'))]
  const result = replayProcess(shared,split)
  assert.equal(result.missing.variants,0)
  assert.equal(result.missing.joins,1)
  assert.deepEqual(result.deviations,[{group:'joins',action:'post',types:['item'],count:2,sample:'y'}])
})

test('all novel patterns are counted even if the sample is truncated',()=>{
  const ref = trace(['x','x'])
  const next = trace(['y','z'])
  const r = replayProcess(ref,next,{limit:1})
  assert.deepEqual(r.deviations,[{group:'starts',type:'item',action:'y',count:1,sample:'a0'}])
  assert.equal(r.total,6)
  assert.equal(r.omitted,5)
  assert.equal(replayProcess(ref,next).deviations.length,6)
  assert.deepEqual(mineProcess(ref).conflicts,[])
})

test('tuple labels do not collide across types, actions or duplicate sequences',()=>{
  const a = {type:'a:b',id:'c'}, b = {type:'a',id:'b:c'}
  const r = mineProcess([
    event('a','a:b',a),event('b','c',a),event('c','a',b),event('d','b:c',b),
    ...trace(['__proto__','toString'],'x'),...trace(['__proto__','toString'],'y')
  ])
  assert.equal(r.objects,4)
  assert.equal(r.edges.length,3)
  assert.deepEqual(r.variants[0],{type:'item',steps:['__proto__','toString'],count:2,sample:'x'})
})

test('reject ambiguous identifiers, unknown fields and over-budget logs',()=>{
  const first = event('1','x',item('1'))
  for (const bad of [[],[{}],[first,first],[{...first,extra:true}],[event('a','x')],
    [event('a','x',item('1'),item('1'))],[event('a','x',item(' '))],[event('a','x'.repeat(129),item('1'))],
    [event('a','x',...Array.from({length:17},(_,i)=>item(String(i))))],Array(16385)]) {
    assert.throws(()=>mineProcess(bad))
  }
  for (const options of [null,{max:1},{limit:0},{limit:1.5},{limit:257}]) {
    assert.throws(()=>replayProcess([first],[first],options))
  }
  const sixteen = Array.from({length:16},(_,i)=>item(String(i)))
  const full = Array.from({length:4097},(_,i)=>event(String(i),'x',...sixteen))
  assert.throws(()=>mineProcess(full),/links/)
})
