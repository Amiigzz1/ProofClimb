import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync,writeFileSync,mkdtempSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { infer } from '../skills/proofclimb/scripts/infer.mjs'
import { capture,generate,continuity,challengeBatch } from '../skills/proofclimb/scripts/continuity.mjs'
import { desks } from '../examples/continuity/desks.mjs'
import { meter } from '../examples/continuity/meter.mjs'

const dir=new URL('../examples/continuity/',import.meta.url)
const load=name=>JSON.parse(readFileSync(new URL(name+'.json',dir)))
const root=fileURLToPath(dir)
const policy=load('transfer')
policy.explore.motifs=[{id:'earning',setup:['open','stamp'],cycle:['move','settle'],
  reset:['move','stamp'],handoff:['move'],undo:['pause'],readers:['west','east'],delays:['pause'],finish:['settle']}]
const adapter=desks('new')
const options={adapter,keep:{maxPaths:280,maxActions:2400}}
const plan=guided=>infer(root,policy,{...options,guided})
test('deterministic coverage proposals retain the original paths and distinguish final selection',()=>{
  const r=plan({})
  assert.equal(r.decision,'proposed')
  assert.deepEqual(r,plan({}))
  assert.deepEqual(generate(r.policy).paths.slice(0,160),generate(policy).paths)
  assert.ok(r.guided.transitions<=512 && r.guided.features>0)
  assert.deepEqual(r.guided.periods.find(([t])=>t==='move'),['move',2])
  assert.equal(r.guidedCoverage.selected+r.guidedCoverage.unselected,r.guided.proposed)
  assert.equal(r.guidedCoverage.missing+r.guidedCoverage.represented,r.guided.features)
  assert.ok(r.guidedCoverage.selected)
  const limited=plan({limit:1})
  assert.equal(limited.guided.proposed,1)
  assert.notEqual(r.guidedCoverage.selectionPin,limited.guidedCoverage.selectionPin)
})
test('coverage hints change feature evidence while a reduced budget stays explicit',()=>{
  const before=plan({})
  const rich=plan({features:({after})=>after.credit[0]>0?['paid']:[]})
  assert.equal(rich.guided.features,before.guided.features+1)
  const short=plan({budget:1})
  assert.ok(short.guided.truncated)
  assert.equal(short.guided.transitions,1)
  const retained=infer(root,policy,{adapter,guided:{},keep:{maxPaths:160,maxActions:1200}})
  assert.ok(retained.guidedCoverage.unselected>0)
  assert.ok(retained.guidedCoverage.missing>0)
})
test('invalid settings and changing feature reports fail closed',()=>{
  for(const x of [null,{budget:0},{limit:0},{features:()=>[null]},{other:0},{features:()=>['x'.repeat(129)]}])
    assert.throws(()=>plan(x))
  let i=0
  assert.throws(()=>plan({features:()=>[String(++i)]}),/replay/)
  assert.throws(()=>infer(root,policy,{guide:{}}))
  assert.throws(()=>infer(root,policy,{guided:{}}))
})
function batch(t) {
  const folder=mkdtempSync(join(tmpdir(),'receipts-'))
  t.after(()=>rmSync(folder,{recursive:true,force:true}))
  const spec=load('policy')
  function put(id,body) {
    const name=join(folder,id+'.json')
    writeFileSync(name,JSON.stringify(body))
    return name
  }
  function record(actor,version,rev) {
    return put(actor,capture(spec,{actor,execution:actor,revision:rev.repeat(64),suite:'a'.repeat(64),
      environment:'b'.repeat(64)},meter('old'),meter(version)))
  }
  const inputs=[put('setup',spec),record('old','old','c'),record('ref','new','d')]
  const pin=continuity('lock',...inputs).lock_sha256
  const paths=[record('healthy','new','e'),record('fault','lost-credit','f')]
  return {inputs,pin,paths,put}
}
test('batch results match one-shot challenges in input order including a surviving control',t=>{
  const {inputs,pin,paths}=batch(t)
  const checks=challengeBatch(...inputs,pin,paths)
  assert.deepEqual(checks,paths.map(p=>continuity('challenge',...inputs,pin,p)))
  assert.deepEqual(checks.map(x=>x.decision),['survived','exposed'])
})
test('a stale baseline, duplicate execution or invalid receipt invalidates the batch',t=>{
  const {inputs,pin,paths,put}=batch(t)
  assert.throws(()=>challengeBatch(...inputs,pin,[]))
  assert.throws(()=>challengeBatch(...inputs,pin,[paths[0],paths[0]]))
  const copy=put('copy',JSON.parse(readFileSync(paths[0])))
  assert.throws(()=>challengeBatch(...inputs,pin,[paths[0],copy]),/distinct execution/)
  assert.throws(()=>challengeBatch(...inputs,pin,[paths[0],put('bad',{})]))
  assert.throws(()=>challengeBatch(...inputs,'1'.repeat(64),paths))
  writeFileSync(inputs[1],readFileSync(inputs[1],'utf8')+'\n')
  assert.throws(()=>challengeBatch(...inputs,pin,paths))
})
