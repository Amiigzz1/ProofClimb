import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { infer } from '../skills/proofclimb/scripts/infer.mjs'
import { generate } from '../skills/proofclimb/scripts/continuity.mjs'
import { checkRules, discover } from '../skills/proofclimb/scripts/transitions.mjs'
import { desks } from '../examples/continuity/desks.mjs'

const root = fileURLToPath(new URL('../examples/continuity/',import.meta.url))
const cli = fileURLToPath(new URL('../skills/proofclimb/scripts/hc.mjs',import.meta.url))
const base = ()=>JSON.parse(readFileSync(join(root,'transfer.json')))
function folder(t) {
  const path = mkdtempSync(join(tmpdir(),'infer-'))
  t.after(()=>rmSync(path,{recursive:true,force:true}))
  return path
}
function policy() {
  return {version:2,files:['core.js'],checks:{p:'preserve',e:'exception',c:'change',j:'joint'},
    rollback:true,histories:[{id:'basic',prefix:['init'],steps:['add','peek'],alternatives:{}}],
    explore:{seed:11,actions:['init','add','peek','drop','flip','slow','fast','reset'],
      transfers:[],retain:false,maxPaths:512,maxActions:4096}}
}

test('CLI reads source and foreign keys without executing code, then emits a usable policy',t=>{
  const dir = folder(t),p = policy()
  p.files = ['core.js','storage.sql','read.php']
  writeFileSync(join(dir,'core.js'),"throw Error('unused'); if (op === 'init') s.boxes.push(item)")
  writeFileSync(join(dir,'storage.sql'),'CREATE TABLE boxes (id INT PRIMARY KEY); CREATE TABLE tags (box_id INT REFERENCES boxes(id));')
  writeFileSync(join(dir,'read.php'),"<?php if ($op === 'peek') return $row->box_id;")
  const path = join(dir,'policy.json')
  writeFileSync(path,JSON.stringify(p))
  const run = (...args)=>spawnSync(process.execPath,[cli,'infer',dir,path,...args],{encoding:'utf8'})
  const r = run()
  assert.equal(r.status,0,r.stdout)
  const report = JSON.parse(r.stdout)
  assert.equal(report.pilot,null)
  assert.equal(report.source.relations[0].target,'boxes')
  assert(report.tests.some(x=>x.rule==='foreign-key' && x.prefix[0]==='init' && x.steps[0]==='peek'))
  assert(report.tests.some(x=>x.rule==='orphan-control'))
  assert.equal(generate(JSON.parse(run('--policy').stdout)).plan_sha256,report.plan)
  assert.equal(run('--execute').status,2)
  assert.equal(run('--keep','511','4096','--policy').status,2)
})

test('no relationship stays open, path and source limits apply before execution',t=>{
  const dir = folder(t),p = policy()
  writeFileSync(join(dir,'core.js'),"// if (op === 'add') s.commands.push(op)")
  assert.equal(infer(dir,p).decision,'review')
  for (const path of ['../core.js','private.key','node_modules/a.js','/core.js']) {
    assert.throws(()=>infer(dir,{...p,files:[path]}))
  }
  writeFileSync(join(dir,'core.js'),Buffer.alloc(1048577))
  assert.throws(()=>infer(dir,p),/MiB/)
  assert.throws(()=>infer(dir,{...p,version:1}),/version 2/)
})

test('retain exactly the original paths and bind source, budgets and seed',()=>{
  const input = base(), copy = structuredClone(input)
  const original = generate(input)
  const result = infer(root,input,{adapter:desks('new'),keep:{maxPaths:320,maxActions:3200}})
  assert.deepEqual(input,copy)
  const plan = generate(result.policy)
  assert.equal(result.carriedPaths,original.paths.length)
  assert.deepEqual(plan.paths.slice(0,result.carriedPaths),original.paths)
  assert.equal(result.selected,result.tests.length)
  for (const [i,probe] of plan.selection.inferredTests.entries()) {
    const rows = plan.paths.filter(p=>p.fixture===probe.fixture)
    assert.equal(rows.length,4)
    const row = rows.find(p=>p.lane==='resume')
    assert.deepEqual(row.prefix,result.tests[i].prefix)
    assert.deepEqual(row.steps,result.tests[i].steps)
  }
  for (const edit of [o=>o.seed++,o=>o.inferred.keep.plan='0'.repeat(64),o=>o.inferred.source='invalid',
    o=>o.inferred.probes[0].steps=['missing'],o=>o.inferred.probes[0].prefix=[],o=>o.inferred.probes[0].rule='constructor']) {
    const changed = structuredClone(result.policy)
    edit(changed.explore)
    assert.throws(()=>generate(changed))
  }
  let calls = 0
  const adapter = {initial:()=>{calls++}}
  for (const maxPaths of [0,159,513,200.5]) {
    assert.throws(()=>infer(root,input,{adapter,keep:{maxPaths,maxActions:1200}}),/limits/)
  }
  assert.equal(calls,0)
})

test('a prior optional motif never becomes mandatory and full plans expose missing probes',()=>{
  const p = base()
  Object.assign(p.explore,{retain:false,maxPaths:16,motifs:[{id:'one',setup:[],cycle:['move'],
    reset:['resume'],handoff:[],undo:[],readers:['west','east'],delays:[],finish:[]}]})
  const full = infer(root,p,{keep:{maxPaths:16,maxActions:1200}})
  assert.equal(full.decision,'review')
  assert.equal(full.unselected,full.tests.length)
  const expanded = infer(root,p,{keep:{maxPaths:20,maxActions:1200}})
  assert.equal(expanded.selected,1)
  assert.deepEqual(generate(expanded.policy).paths.slice(0,16),generate(p).paths)
})

test('a small inferred group can consume unused diagnostic headroom',t=>{
  const dir = folder(t),p = policy()
  writeFileSync(join(dir,'core.js'),"if (op === 'drop') s.count++")
  p.rollback = false
  p.histories[0].steps = ['peek','peek','peek']
  Object.assign(p.explore,{maxPaths:6,maxActions:18})
  const r = infer(dir,p)
  assert.equal(r.selected,1)
  assert.equal(generate(r.policy).selection.actions,18)
})

function ledger() {
  return {
    initial:()=>({records:[],owner:0,day:0,open:false,events:[]}),
    log:s=>s.events,
    step(s,a) {
      if (a==='init') s.open = true
      if (a==='add' && s.open) { s.records.push([s.owner,s.day]); s.open=false }
      if (a==='drop') s.records.pop()
      if (a==='flip') s.owner = 1-s.owner
      if (a==='slow') s.day++
      if (a==='fast') s.day+=3
      s.events.push(a)
      return {state:s,effect:a}
    },
    observe:(s,a)=>({p:s.open,e:s.owner,c:a==='peek' ? s.records.length : null,j:s.day})
  }
}

test('opaque operations yield observed prerequisites, temporal cases and a real repeated cycle',t=>{
  const dir = folder(t),p = policy()
  writeFileSync(join(dir,'core.js'),"if (op==='drop' && s.day>3) s.records.pop()")
  const r = infer(dir,p,{adapter:ledger()})
  const fact = r.pilot.facts.find(x=>x.action==='add')
  assert.deepEqual(fact.enabledAfter,['init'])
  assert.deepEqual(fact.unchangedAfter,[])
  assert.deepEqual(fact.grows,['records'])
  assert(!r.pilot.facts.some(x=>x.writes.includes('events')))
  assert.deepEqual(r.pilot.toggles,['flip'])
  assert.deepEqual(r.pilot.clocks.map(x=>x.amount),[1,3])
  assert(r.tests.some(x=>x.rule==='aged-import' && x.prefix.at(-1)==='slow' && x.steps[0]==='fast'))
  const twice = r.tests.find(x=>x.rule==='unwind')
  const app = ledger()
  let state = app.initial()
  for (const action of twice.prefix) state = app.step(state,action).state
  assert.equal(state.records.length,2)
  assert.deepEqual(twice.steps.slice(0,2),['drop','drop'])
  assert(r.tests.some(x=>x.rule==='split-ledger' && x.prefix.includes('flip')))
  const renamed = p.explore.actions.map((_,i)=>'x'+i)
  const mapping = Object.fromEntries(p.explore.actions.map((a,i)=>[a,renamed[i]]))
  const alias = {...app,step:(s,a)=>app.step(s,p.explore.actions[renamed.indexOf(a)])}
  const q = structuredClone(p)
  q.explore.actions=renamed
  q.histories[0].prefix=[mapping.init]
  q.histories[0].steps=[mapping.add,mapping.peek]
  const rr = infer(dir,q,{adapter:alias})
  assert.deepEqual(rr.tests.find(x=>x.rule==='unwind').prefix,twice.prefix.map(x=>mapping[x]))
})

test('pinned examples flag changed behavior independently of field insertion order',()=>{
  const p = policy(),app = ledger()
  const pilot = discover(p,app)
  const reorder = x=>Object.fromEntries(Object.entries(x).reverse())
  const other = {...app,initial:()=>reorder(app.initial()),observe:(...args)=>reorder(app.observe(...args))}
  assert.equal(checkRules(pilot,pilot.rulePin,other).decision,'reproduced')
  const wrong = {...app,step:(s,a)=>app.step(s,a==='drop'?'peek':a)}
  assert(checkRules(pilot,pilot.rulePin,wrong).differences.some(x=>x.action==='drop'))
  pilot.rules[0].after.push('add')
  assert.throws(()=>checkRules(pilot,pilot.rulePin,app),/fingerprint/)
})

test('unstable observations, invalid states and source drift stop discovery',t=>{
  const dir = folder(t),p = policy(),app = ledger()
  const path = join(dir,'core.js')
  writeFileSync(path,'// source')
  let n = 0
  assert.throws(()=>infer(dir,p,{adapter:{...app,observe:(...a)=>({...app.observe(...a),j:n++})}}),/Unstable/)
  assert.throws(()=>discover(p,{...app,initial:()=>({n:2**55})}),/integers/)
  assert.throws(()=>infer(dir,p,{adapter:{...app,initial(){writeFileSync(path,'// changed');return app.initial()}}}),/changed/)
})

test('mixed inventory ages and reciprocal movements generate executable restoration checks',t=>{
  const dir = folder(t),p = policy()
  writeFileSync(join(dir,'core.js'),"if (op === 'init') s.idle.push(s.t+3)")
  function pool(fault) {
    return {
      initial:()=>({idle:[],busy:[],t:0,events:[]}),log:s=>s.events,
      step(s,a) {
        if (a==='slow' || a==='fast') s.t+=a==='slow'?1:3
        if (a==='init') {
          if(fault==='refresh')s.idle.fill(s.t+3)
          s.idle.push(s.t+3)
        }
        if (a==='add' && s.idle.length) s.busy.push(s.idle.shift())
        if (a==='drop' && s.busy.length) {
          const until = s.busy.pop()
          s.idle.push(fault==='renew' ? s.t+3 : until)
        }
        s.events.push(a)
        return {state:s,effect:a}
      },
      observe:(s,a)=>({p:s.t,e:null,c:a==='peek'?s.idle.filter(x=>x>=s.t).length:null,j:s.busy.length})
    }
  }
  const r = infer(dir,p,{adapter:pool()})
  const plan = generate(r.policy)
  function play(path,fault) {
    const app = pool(fault), s = app.initial()
    return path.steps.map(a=>app.observe(s,app.step(s,a).effect))
  }
  for (const [method,fault] of [['staggered','refresh'],['returned-age','renew']]) {
    const paths = plan.paths.filter(q=>q.lane==='fresh' && q.mutation==='infer-'+method)
    assert(paths.some(q=>JSON.stringify(play(q))!==JSON.stringify(play(q,fault))))
  }
})

test('an inconsistent continuation during reset search invalidates the pilot',()=>{
  let start=0,count=0
  const app={
    initial(){ start++; count=0; return {items:[],pos:0,events:[]} },
    step(s,a) {
      if (a==='add' && !s.items.length) s.items.push(1)
      if (a==='flip') {
        s.pos++
        if (s.events.length===1 && s.events[0]==='add' && ++count===2) s.pos=start
      }
      s.events.push(a)
      return {state:s,effect:null}
    },
    log:s=>s.events,observe:s=>({p:s.pos,e:null,c:s.items.length,j:null})
  }
  assert.throws(()=>discover({checks:policy().checks,explore:{actions:['add','flip']}},app),/Unstable/)
})
