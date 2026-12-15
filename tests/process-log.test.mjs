import test from 'node:test'
import assert from 'node:assert/strict'
import { mineLog } from '../skills/proofclimb/scripts/process-log.mjs'
import { searchCommands } from '../skills/proofclimb/scripts/command-search.mjs'

const log=['a','b'].flatMap(caseId=>['start','move','start','move'].map((action,sequence)=>({
  caseId,action,sequence,time:sequence*3
})))
const model=mineLog(log)

test('case boundaries, recurrence and durations survive interleaving',()=>{
  assert.deepEqual(model,mineLog([...log].reverse()))
  assert.deepEqual(model.starts,[['start',2]])
  assert.deepEqual(model.ends,[['move',2]])
  assert.equal(model.variants.length,1)
  assert.deepEqual(model.edges.find(e=>e.from==='start'),
    {from:'start',to:'move',cases:2,count:4,timed:4,total:12})
  assert.equal(model.edges.find(e=>e.from==='move').count,2)
})
test('window and missing times stay explicit',()=>{
  const rows=structuredClone(log)
  delete rows[0].time
  const report=mineLog(rows,{window:2})
  assert(report.edges.every(e=>e.from===e.to))
  assert.equal(report.edges.find(e=>e.from==='start').timed,1)
  assert.notEqual(report.pin,model.pin)
})
test('do not conflate activities with delimiter-bearing labels',()=>{
  const rows=['a,b','c','a','b,c'].map((action,sequence)=>({caseId:'one',action,sequence}))
  assert.equal(mineLog(rows).edges.length,3)
})
test('invalid log orders and unknown options need review',()=>{
  assert.throws(()=>mineLog([...log,log[0]]))
  assert.throws(()=>mineLog(log,{windows:1}))
  assert.throws(()=>mineLog([]))
  assert.throws(()=>mineLog([{...log[0],time:10},...log.slice(1)]))
  assert.throws(()=>mineLog(log,{window:0}))
  assert.throws(()=>mineLog([{...log[0],time:-Number.MAX_SAFE_INTEGER},...log.slice(1)]))
})
const ref={initial:()=>({on:false}),step:(s,a)=>({state:{on:a==='start'},effect:s.on})}
test('a command precondition sees current state and counts skipped trials',()=>{
  const out=searchCommands(model,['start','move'],ref,{enabled:(s,a)=>a==='start'||s.on})
  assert(out.skipped>0)
  assert(out.paths.some(p=>p.join()==='start,move'))
  assert(!out.paths.some(p=>p.join().includes('move,move')))
  assert.equal(out.passes,2)
})
test('bound trials and reject volatile command outcomes or async rules',()=>{
  const out=searchCommands(model,['start','move'],ref,{budget:2})
  assert(out.capped && out.trials===2)
  let calls=0
  assert.throws(()=>searchCommands(model,['start','move'],{...ref,
    step:()=>({state:{},effect:++calls})}),/changed/)
  assert.throws(()=>searchCommands(model,['start','move'],ref,{enabled:async()=>true}))
  assert.throws(()=>searchCommands(model,['start','move'],ref,{budget:0}))
})
