import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync,writeFileSync,mkdtempSync,rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { desks } from '../examples/continuity/desks.mjs'
import { meter } from '../examples/continuity/meter.mjs'
import { generate,capture,continuity,reproduce } from '../skills/proofclimb/scripts/continuity.mjs'
import { digest } from '../skills/proofclimb/scripts/progress.mjs'

const example = new URL('../examples/continuity/',import.meta.url)
const read = name => JSON.parse(readFileSync(new URL(name+'.json',example)))
const policy = () => read('transfer')
const metadata = actor => ({actor,execution:actor+'-run',environment:digest('env'),suite:digest('suite'),revision:digest(actor)})
const signature = p => JSON.stringify([p.lane,p.prefix,p.steps])
function setup(t,p,legacy,oracle,wrong) {
  const folder = mkdtempSync(join(tmpdir(),'explore-'))
  t.after(()=>rmSync(folder,{force:true,recursive:true}))
  function put(name,data) {
    const path = join(folder,name+'.json')
    writeFileSync(path,JSON.stringify(data))
    return path
  }
  const before = capture(p,metadata('before'),legacy,legacy)
  const expected = capture(p,metadata('oracle'),legacy,oracle)
  const candidate = capture(p,metadata('wrong'),legacy,wrong)
  const args = [put('policy',p),put('before',before),put('oracle',expected)]
  const lock = () => continuity('lock',...args)
  const pin = lock()
  const files = [...args,pin.lock_sha256,put('wrong',candidate)]
  const adapters = {legacy,expected:oracle,variant:wrong}
  return {put,before,expected,candidate,lock,files,adapters,pin}
}

test('retention includes every legacy path and records the exact spend and omissions',()=>{
  const spec = policy()
  const {explore,...legacy} = spec
  legacy.version = 1
  const baseline = generate(legacy), next = generate(spec)
  assert.deepEqual(next.paths.slice(0,baseline.paths.length).map(signature),baseline.paths.map(signature))
  assert.deepEqual(generate(spec),next)
  assert.equal(next.selection.actions,next.paths.reduce((n,p)=>n+p.steps.length+(p.lane==='fresh'?0:p.prefix.length),0))
  assert.equal(next.observations,next.paths.reduce((n,p)=>n+p.steps.length+1,0))
  assert(next.selection.actions<=explore.maxActions && next.paths.length<=explore.maxPaths)
  assert(next.selection.omittedGroups>0)
  const count = o=>Object.values(o).reduce((a,b)=>a+b,0)
  assert.equal(count(next.selection.offered)-count(next.selection.selected),next.selection.omittedGroups)
  for (const method of ['sample','shift','original','before-transfer','after-transfer','control']) {
    assert(next.paths.some(p=>p.mutation===method))
  }
  spec.explore.seed++
  const changed = generate(spec)
  assert.notDeepEqual(changed.paths,next.paths)
  assert.notEqual(changed.plan_sha256,next.plan_sha256)
  assert.deepEqual(changed.paths.slice(0,next.selection.requiredGroups*4),next.paths.slice(0,next.selection.requiredGroups*4))
})

test('tight exploration still exercises full groups, with real shifted snapshots and logs',()=>{
  const p = policy()
  p.rollback = false
  Object.assign(p.explore,{retain:false,maxPaths:33,maxActions:220})
  const plan = generate(p)
  const legacy = desks('old')
  const r = capture(p,metadata('subject'),legacy,desks('new'))
  assert(plan.paths.length<=33 && plan.selection.actions<=220)
  assert.equal(plan.paths.length%3,0)
  assert(!plan.paths.some(q=>q.lane==='rollback'))
  for (const path of plan.paths.filter(q=>q.lane==='resume')) {
    const state = path.prefix.reduce((s,a)=>legacy.step(s,a).state,legacy.initial())
    assert.equal(r.fixtures[path.fixture],digest({snapshot:legacy.snapshot(state),events:legacy.log(state)}))
    assert.deepEqual(r.rows[path.id][0],desks('new').observe(state,null))
  }
  assert(plan.paths.some(q=>q.mutation==='original'))
})

test('malformed policies or impossible budgets fail before collecting anything',()=>{
  for (const edit of [
    x=>x.actions.pop(),x=>x.actions.push('move'),x=>x.transfers[0].to='west',
    x=>x.transfers[0].setup=[],x=>x.transfers.push({...x.transfers[0]}),
    x=>x.seed=-1,x=>x.seed=2**32,x=>x.seed=1.5,x=>x.retain=1,x=>x.extra=true,
    x=>x.maxPaths=3,x=>x.maxActions=1,x=>x.maxPaths=513,x=>x.maxActions=32769
  ]) {
    const p=policy()
    edit(p.explore)
    assert.throws(()=>generate(p))
  }
})

test('opposite transfer controls cannot crowd out useful cases through duplicate optional probes',()=>{
  const p=policy()
  p.explore.retain=false
  p.explore.transfers.push({...p.explore.transfers[0],from:'east',to:'west'})
  const rows=generate(p).paths.filter(p=>p.lane==='resume')
  assert.equal(new Set(rows.map(signature)).size,rows.length)
})

test('a clean handoff changes the owner but no earned credit. Misattribution is reproducible',t=>{
  const h = setup(t,policy(),desks('old'),desks('new'),desks('misassigned'))
  assert.deepEqual(h.pin.readers[0].unobserved,['from','to'])
  assert(h.pin.readers[0].shared.includes('desk'))
  const failure = reproduce(...h.files,h.adapters)
  assert.equal(failure.decision,'exposed')
  assert(failure.transfers.some(r=>r.fields.includes('credit')))
  assert.deepEqual(failure.reproduction.actions,['stamp','move','west'])
  assert.equal(failure.reproduction.length,3)
  assert.equal(failure.reproduction.shortestSubsequence,true)
  assert.deepEqual(failure,reproduce(...h.files,h.adapters))
  const limited=reproduce(...h.files,h.adapters,1)
  assert.equal(limited.reproduction.shortestSubsequence,false)
  assert.equal(limited.reproduction.exhausted,true)
  assert.throws(()=>reproduce(...h.files,h.adapters,0),/trials/)
  assert.throws(()=>reproduce(...h.files,{...h.adapters,variant:desks('new')}),/recorded/)
  assert.throws(()=>reproduce(...h.files.toSpliced(3,1,digest('other')),h.adapters),/digest/)
})

test('distinct reader changes are visible and global state alone does not prove reader coverage',t=>{
  const p=policy()
  const app=desks('new')
  const observe=app.observe
  app.observe=(s,a)=>({...observe(s,a),credit:['west','east'].includes(a) ? Number(a===s.desk) : observe(s,a).credit})
  const h=setup(t,p,desks('old'),app,app)
  const reader=h.pin.readers[0]
  assert.deepEqual(reader.unobserved,[])
  assert.deepEqual(new Set(reader.affected.flatMap(x=>x.fields)),new Set(['credit']))
  assert.equal(reproduce(...h.files,h.adapters).reproduction,null)
})

test('even matching native receipts must bind equal old prefixes to the same digest',t=>{
  const h=setup(t,policy(),desks('old'),desks('new'),desks('misassigned'))
  for(const [name,receipt]of [['before',h.before],['oracle',h.expected]]) {
    receipt.fixtures.g1=digest('other')
    h.put(name,receipt)
  }
  assert.throws(h.lock,/same prefix/)
})

test('old data restore failure drops repeated tokens, preserves the opening and rechecks fixture stability',t=>{
  const p=read('policy')
  p.histories[0].prefix=[...Array(22).fill('tick'),'pause','pause']
  p.version=2
  p.explore={actions:['tick','pause','resume','bonus','reset','zero'],seed:0,maxPaths:4,maxActions:128,retain:false,transfers:[]}
  const bad=meter('new'),resume=bad.resume
  bad.resume=bytes=>{
    const s=resume(bytes)
    if(s.log.filter(a=>a==='pause').length>=2) s.paused=false
    return s
  }
  const h=setup(t,p,meter('old'),meter('new'),bad)
  const r=reproduce(...h.files,h.adapters,8).reproduction
  assert.deepEqual(r.prefix,['pause','pause'])
  assert.deepEqual(r.actions,[])
  assert.equal(r.lane,'resume')
  assert(r.shortestSubsequence)
  const drift=meter('old')
  let run=0
  drift.snapshot=s=>JSON.stringify(s.log.length===2 ? {...s,run:++run} : s)
  assert.throws(()=>reproduce(...h.files,{...h.adapters,legacy:drift}),/Unstable replay/)
})

test('bounded capture rejects excessive data before materializing every row',()=>{
  const app=desks('new')
  let calls=0
  app.observe=()=>{calls++;return {desk:'x'.repeat(16384),paused:false,credit:1,payout:0}}
  assert.throws(()=>capture(policy(),metadata('subject'),desks('old'),app),/1 MiB/)
  assert(calls<=65)
})

test('public CLI and standalone example agree on selected controls',()=>{
  const cli=fileURLToPath(new URL('../skills/proofclimb/scripts/hc.mjs',import.meta.url))
  const run=(...args)=>{
    const child=spawnSync(process.execPath,args,{encoding:'utf8'})
    assert.equal(child.status,0,child.stdout+child.stderr)
    return JSON.parse(child.stdout)
  }
  assert.deepEqual(run(cli,'continuity','plan',fileURLToPath(new URL('transfer.json',example))),generate(policy()))
  const demo=run(fileURLToPath(new URL('demo.mjs',example)),'--transfer')
  assert.equal(demo.variant.decision,'exposed')
  assert.equal(demo.result.decision,'matched')
})
