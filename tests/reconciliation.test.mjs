import test from 'node:test'
import assert from 'node:assert/strict'
import { reconcile } from '../skills/proofclimb/scripts/reconciliation.mjs'

const a={book:1,part:'2',amount:0},b={book:1,part:'2',amount:3}
test('cancel identical duplicate copies and retain separate surplus counts',()=>{
  const x=reconcile([a,a,b],[a,b,b],{keys:['book']})
  assert.equal(x.decision,'different')
  assert.equal(x.missing,1)
  assert.equal(x.extra,1)
  assert.equal(x.changed,0)
  assert.equal(x.duplicates,1)
})
test('key types, compound boundaries and absent values are distinct',()=>{
  const x=reconcile([a],[{...a,book:'1'}],{keys:['book','part']})
  assert.equal(x.missing,1)
  assert.equal(x.extra,1)
  assert.equal(reconcile([a],[b],{keys:['book','part']}).changed,1)
  assert.throws(()=>reconcile([a],[{...a,book:null}],{keys:['book']}))
  assert.throws(()=>reconcile([a],[b],{keys:['other']}))
  assert.throws(()=>reconcile([a],[b],{key:['book']}))
})
test('missing evidence and non-unique required identities stay open',()=>{
  assert.equal(reconcile([],[]).decision,'review')
  assert.equal(reconcile([a,b],[a,b],{keys:['book'],unique:true}).decision,'review')
  assert.equal(reconcile([a,b],[a,b],{keys:['book']}).decision,'matched')
})
test('order is optional for rows, required for nested arrays',()=>{
  assert.equal(reconcile([a,b],[b,a]).decision,'matched')
  assert.equal(reconcile([a,b],[b,a],{ordered:true}).reordered,true)
  assert.equal(reconcile([[1,2]],[[2,1]]).decision,'different')
  assert.equal(reconcile([{amount:0,part:'2',book:1}],[a]).decision,'matched')
})
test('report cap does not truncate counts and pins bind data',()=>{
  const x=reconcile([a,a,a],[b],{limit:0})
  assert.equal(x.missing,3)
  assert.equal(x.examples.length,0)
  assert.equal(x.pin,reconcile([a,a,a],[b]).pin)
  assert.notEqual(x.pin,reconcile([a,a],[b]).pin)
})
test('lossy inputs are rejected',()=>{
  for(const v of [NaN,-0,Infinity,2**55,undefined,Array(1),new Date(),{get id(){return 1}}])
    assert.throws(()=>reconcile([v],[null]))
})
test('exhaustive small bag differences agree with frequency subtraction',()=>{
  const items=[null,0,'0',false],bags=[[]]
  for(const i of items)for(const j of items)bags.push([i,j])
  for(const x of bags)for(const y of bags) {
    const n=(v,t)=>t.filter(a=>a===v).length
    const missing=items.reduce((s,v)=>s+Math.max(0,n(v,x)-n(v,y)),0)
    const r=reconcile(x,y)
    assert.equal(r.missing,missing)
    assert.equal(r.extra,missing+y.length-x.length)
  }
})
