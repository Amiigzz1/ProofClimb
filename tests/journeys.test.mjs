import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { digest } from '../skills/proofclimb/scripts/progress.mjs'
import { capture, continuity, generate, reproduce } from '../skills/proofclimb/scripts/continuity.mjs'
import { infer } from '../skills/proofclimb/scripts/infer.mjs'
import { desks } from '../examples/continuity/desks.mjs'

const root = fileURLToPath(new URL('../examples/continuity/',import.meta.url))
const cli = fileURLToPath(new URL('../skills/proofclimb/scripts/hc.mjs',import.meta.url))
const policy = ()=>JSON.parse(readFileSync(join(root,'transfer.json')))
const keep = {maxPaths:320,maxActions:3200}
const target = ({after,action})=>action==='settle' && after.payout>=2 && after.credit.every(n=>n>=2)
const enabled = ({state,action})=>['stamp','move'].includes(action) ||
  action==='settle' && state.credit[state.desk==='west' ? 0 : 1]>0
const search = {depth:12,budget:512,enabled,target}

test('reach an interacting goal and confirm its selected fresh path without changing earlier cases',()=>{
  const base = policy(),original = generate(base)
  const result = infer(root,base,{adapter:desks('new'),keep,search})
  const plan = generate(result.policy)
  assert.deepEqual(plan.paths.slice(0,original.paths.length),original.paths)
  assert.deepEqual(result,infer(root,base,{adapter:desks('new'),keep,search}))
  assert.equal(result.decision,'proposed')
  const {spent,transitions,blocked,deepest} = result.search
  assert.equal(spent,transitions+blocked)
  assert(spent<=search.budget && blocked>0 && deepest<=search.depth)
  const path = plan.paths.find(p=>p.id===result.target.id)
  assert.equal(path.lane,'fresh')
  const app = desks('new')
  let state = app.initial()
  for (const action of path.steps.slice(0,result.target.step)) {
    assert(enabled({state,action}))
    state = app.step(state,action).state
  }
  assert(target({after:state,action:path.steps[result.target.step-1]}))
})

test('unreachable or unavailable transitions leave a target pending',()=>{
  const r = infer(root,policy(),{adapter:desks('new'),search:{...search,enabled:()=>false}})
  assert.equal(r.search.transitions,0)
  assert.equal(r.decision,'review')
  assert.equal(r.target,undefined)
  assert.match(r.reason,/target/)
  const short = infer(root,policy(),{adapter:desks('new'),search:{...search,depth:3}})
  assert.equal(short.decision,'review')
})

test('a retained inferred plan preserves every path, including omitted diagnostics and prior pins',()=>{
  const first = infer(root,policy(),{adapter:desks('new'),keep:{maxPaths:184,maxActions:2000}})
  assert(first.unselected>0)
  const next = infer(root,first.policy,{adapter:desks('new'),keep,search})
  assert.deepEqual(generate(next.policy).paths.slice(0,next.carriedPaths),generate(first.policy).paths)
  assert.equal(next.policy.explore.inferred.keep.plan,first.plan)
  const bad = structuredClone(next.policy)
  bad.explore.inferred.keep.prior.probes[0].prefix.push('move')
  assert.throws(()=>generate(bad),/retained plan changed/)
  assert.throws(()=>infer(root,next.policy,{keep}),/extend an inferred plan once/)
  assert.throws(()=>infer(root,first.policy,{}),/keep/)
})

test('invalid limits never run a reference and predicates must be stable booleans',()=>{
  let called = 0
  for (const options of [{depth:1},{budget:0},{depth:25},{budget:8193},{target:'x'},{unknown:1}]) {
    const adapter = {initial:()=>{called++}}
    assert.throws(()=>infer(root,policy(),{adapter,search:{...search,...options}}))
  }
  assert.equal(called,0)
  assert.throws(()=>infer(root,policy(),{search}),/trusted reference/)
  const adapter = desks('new')
  assert.throws(()=>infer(root,policy(),{adapter,search:{...search,target:()=>1}}),/boolean/)
  assert.throws(()=>infer(root,policy(),{adapter,search:{...search,enabled:()=>++called===1}}),/Unstable/)
})

function simple() {
  return {version:2,files:['desks.mjs'],checks:{p:'preserve',e:'exception',c:'change',j:'joint'},
    histories:[{id:'a',prefix:['add'],steps:['add','add'],alternatives:{}}],rollback:true,
    explore:{actions:['add','peek'],transfers:[],maxActions:4096,maxPaths:4,seed:13,retain:false}}
}
function demo(mode,lane) {
  return {
    initial:()=>({count:0,kind:'fresh',events:[]}),
    step(s,a) { if (a==='add') s.count++; s.events.push(a); return {state:s,effect:a} },
    log:s=>s.events,
    observe:(s,action)=>({p:s.count,e:null,c:mode ? s.count : null,
      j:mode ? s.count+Number(mode===2 && s.kind===lane && (lane!=='fresh' || !action)) : null}),
    snapshot:s=>({...s,count:s.count+Number(mode===2 && lane==='rollback')}),
    resume:s=>({...s,kind:'resume'}),rebuild:events=>({count:events.length,kind:'rebuild',events})
  }
}
function example(prefix,actions,lane='resume') {
  const row = {lane,prefix,actions,length:prefix.length+actions.length,fields:['j']}
  const result = {decision:'exposed',witness:row,reproduction:{...row,trace_sha256:digest(row)}}
  return {result,pin:digest(result)}
}

test('all four opening failures survive actual capture, reduction, CLI reuse and replay within a full plan',t=>{
  const dir = mkdtempSync(join(tmpdir(),'journey-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const save = (file,value)=>{
    const path = join(dir,file+'.json')
    writeFileSync(path,JSON.stringify(value))
    return path
  }
  const p = simple(),examples = []
  const file = save('policy',p)
  for (const lane of ['fresh','resume','rebuild','rollback']) {
    const [legacy,expected,variant] = [0,1,2].map(i=>demo(i,lane))
    const receipts = [legacy,expected,variant].map((app,i)=>save('receipt'+i,capture(p,{
      actor:'app'+i,execution:'exec'+i,revision:digest(i),suite:digest(p),environment:digest(1)
    },legacy,app)))
    const evidence = [file,...receipts.slice(0,2)]
    const lock = continuity('lock',...evidence)
    const result = reproduce(...evidence,lock.lock_sha256,receipts[2],{legacy,expected,variant})
    assert.equal(result.reproduction.lane,lane)
    assert.equal(result.reproduction.actions.length,0)
    examples.push({result,pin:digest(result)})
  }
  const out = spawnSync(process.execPath,[cli,'infer',root,file,'--examples',save('examples',examples),
    '--keep','4','4096','--policy'],{encoding:'utf8'})
  assert.equal(out.status,0,out.stdout)
  const replay = JSON.parse(out.stdout)
  const plan = generate(replay)
  assert.deepEqual(plan.paths,generate(p).paths)
  assert.equal(plan.selection.inferredTests[0].fixture,'g0')
  assert.equal(infer(root,p,{examples}).regressionPins.length,4)
})

test('pinned cases take priority, insufficient space remains explicit',()=>{
  const p = simple()
  const examples = [example(['peek'],['add']),example(['add'],['peek']),example(['peek'],['peek'])]
  const narrow = infer(root,p,{examples})
  assert.equal(narrow.decision,'review')
  assert.match(narrow.reason,/prior failure/)
  p.explore.maxPaths=16
  const wide = infer(root,p,{examples})
  assert.equal(wide.decision,'proposed')
  assert.equal(generate(wide.policy).selection.inferredTests.filter(t=>t.rule==='regression' && t.fixture).length,3)
  const edited = structuredClone(examples)
  edited[0].result.reproduction.actions=['peek']
  assert.throws(()=>infer(root,p,{examples:edited}),/pin/)
  edited[0].pin=digest(edited[0].result)
  assert.throws(()=>infer(root,p,{examples:edited}),/pin/)
  assert.throws(()=>infer(root,{...p,rollback:false},{examples:[example(['add'],[],'rollback')]}),/lane/)
})

test('a target can share an already selected history with a saved failure',()=>{
  const p = simple()
  const r = infer(root,p,{adapter:demo(1),examples:[example(['add'],['add'])],
    search:{budget:24,depth:3,target:({after})=>after.count===2}})
  assert.equal(r.decision,'proposed')
  assert.deepEqual(r.target,{id:'g0.fresh',step:2})
  assert.equal(r.tests[0].rule,'regression')
})

test('a log-only model can progress through eight gates when the projected state changes',()=>{
  const p = simple()
  const commands = Array.from({length:8},(_,i)=>'event'+i)
  p.explore.actions.push(...commands)
  const adapter = {
    initial:()=>({journal:[]}),
    log:s=>s.journal,
    step(s,a) {
      const ok = a===commands[s.journal.filter(x=>x.ok).length]
      s.journal.push({ok})
      return {state:s,effect:ok}
    },
    observe:(s,effect)=>({p:s.journal.filter(x=>x.ok).length,e:effect,c:null,j:null})
  }
  const r = infer(root,p,{keep:{maxPaths:40,maxActions:4096},adapter,search:{depth:10,budget:400,
    target:({after})=>after.journal.filter(x=>x.ok).length===8}})
  assert.equal(r.decision,'proposed')
  assert.equal(r.target.step,8)
  const found=generate(r.policy).paths.find(t=>t.id===r.target.id)
  assert.deepEqual(found.steps.slice(0,r.target.step),commands)
})
