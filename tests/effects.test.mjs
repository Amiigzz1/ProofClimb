import test from 'node:test'
import assert from 'node:assert/strict'
import { example,relations } from '../examples/continuity/effects.mjs'
import { effects } from '../skills/proofclimb/scripts/effects.mjs'

const run=(a,b=structuredClone(a),fk=relations)=>effects(a,b,fk).cases[0]
test('before and after FK paths follow grandchildren with no raw record values',()=>{
  const rows=example()
  rows[0].before.labels[0].aisle='rare-marker'
  const result=run(rows)
  assert.equal(result.status,'reproduced')
  assert.equal(result.changes.length,2)
  const change=result.changes.find(r=>r.table==='labels')
  assert.equal(change.before.length,2)
  assert.equal(change.link,'reachable')
  assert.ok(!JSON.stringify(result).includes('rare-marker'))
})

test('changing the record target separates old and new connectivity',()=>{
  const rows=example(),r=rows[0]
  r.root={table:'stores',id:1}
  const moved=run(rows).changes.find(x=>x.table==='bins')
  assert.equal(moved.before.length,1)
  assert.equal(moved.after,null)
  r.root.id=2
  const copy=run(rows).changes.find(x=>x.table==='bins')
  assert.equal(copy.before,null)
  assert.equal(copy.after.length,1)
})

test('cycles terminate and missing keys or an extra sibling force review',()=>{
  const rows=example(),r=rows[0]
  for(const side of [r.before,r.after])side.bins.forEach(b=>b.twin=b.id)
  const fk=[...relations,{from:'bins',field:'twin',to:'bins'}]
  assert.equal(run(rows,structuredClone(rows),fk).status,'reproduced')
  r.after.items[1].bin=99
  assert.deepEqual(run(rows).reasons,['incomplete-graph','unlinked-change'])
  r.after.items[1].bin=4
  r.after.bins[1].extra=true
  assert.ok(run(rows).reasons.includes('shared-parent'))
})

test('service multiplicity and order survive. Empty coverage stays unknown',()=>{
  const a=example(),b=example()
  b[0].events.push({...b[0].events[0]})
  assert.deepEqual(run(a,b).reasons,['repeat-drift'])
  b[0].events[1].correlation='elsewhere'
  assert.deepEqual(run(b).reasons,['uncorrelated-event'])
  a[0].events=[]
  assert.equal(run(a).eventCoverage,'unknown')
})

test('row order is irrelevant, repeated controls and rollback are mandatory',()=>{
  const a=example(),b=example()
  b[0].after.items.reverse()
  assert.equal(run(a,b).status,'reproduced')
  b[0].rollback=false
  b[0].checks[0].pass=false
  assert.deepEqual(run(a,b).reasons,['control','rollback','repeat-drift'])
})

test('repeated FK changes reveal a survivor without attaching unrelated siblings',()=>{
  const a=example(),r=a[0]
  r.kind='delete'
  r.root={table:'stores',id:1}
  r.before.notes=[{id:10,store:1}]
  r.after.notes=[{id:10,store:2}]
  r.after.stores=[{id:2}]
  r.after.notes.push({id:11,store:2})
  r.after.labels[0].aisle='A'
  const fk=[...relations,{from:'notes',field:'store',to:'stores'}]
  const c=run(a,structuredClone(a),fk)
  assert.equal(c.status,'reproduced')
  assert.equal(c.successor.via.length,2)
  assert.equal(c.changes.find(x=>x.change==='insert').link,'successor')
  r.after.notes[0].store=null
  assert.ok(run(a,structuredClone(a),fk).reasons.includes('uncertain-successor'))
  r.after.stores.push({id:8})
  r.after.notes[0].store=8
  assert.ok(run(a,structuredClone(a),fk).reasons.includes('uncertain-successor'))
})

test('shared owner does not override an equally short descendant path',()=>{
  const a=example(),r=a[0]
  for(const side of [r.before,r.after]){
    side.owners=[{id:9}]
    side.bins.forEach(b=>b.owner=9)
    side.labels[0].owner=9
  }
  const fk=[{from:'bins',field:'owner',to:'owners'},{from:'labels',field:'owner',to:'owners'},...relations]
  const x=run(a,structuredClone(a),fk)
  assert.equal(x.status,'reproduced')
  assert.deepEqual(run(a,structuredClone(a),fk.reverse()),x)
})

test('a repeated rejection requires a specific outcome and an unchanged projection',()=>{
  const a=example()
  a[0].after=structuredClone(a[0].before)
  assert.deepEqual(run(a).reasons,['no-observed-change'])
  a[0].rejection='AlreadyClosed'
  assert.equal(run(a).status,'reproduced')
  const b=structuredClone(a)
  b[0].rejection='Other'
  assert.deepEqual(run(a,b).reasons,['repeat-drift'])
  a[0].after.items.pop()
  assert.ok(run(a).reasons.includes('change-on-rejection'))
})

test('invalid evidence never silently replaces a primary key or relation',()=>{
  const a=example()
  assert.throws(()=>run(a,a,[...relations,relations[0]]))
  assert.throws(()=>run([...a,...a]))
  a[0].before.items.push({id:5})
  assert.throws(()=>run(a))
})

test('deletion keeps the old path and restore keeps the new one',()=>{
  const a=example(),r=a[0]
  r.kind='delete'
  r.after.labels=[]
  const old=run(a).changes.find(x=>x.table==='labels')
  assert.equal(old.change,'remove')
  assert.equal(old.after,null)
  ;[r.before,r.after]=[r.after,r.before]
  r.kind='restore'
  const added=run(a).changes.find(x=>x.table==='labels')
  assert.equal(added.change,'insert')
  assert.equal(added.before,null)
})
