import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync,rmSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { digest } from '../skills/proofclimb/scripts/progress.mjs'
import { pin,compare,rehearse,referenceTrace,restore } from '../skills/proofclimb/scripts/restore.mjs'
import { example,desks,trial } from '../examples/restore/demo.mjs'

const meta = actor=>({actor,execution:actor+'-run',revision:digest('revision'),environment:digest('runtime')})
function study(record=example(),implementation=desks) {
  const frozen=pin(record).pin
  const collect=actor=>rehearse(record,frozen,meta(actor),implementation())
  const first=collect('author'), second=collect('reviewer')
  return {record,frozen,first,second,check:()=>compare(record,frozen,first,second)}
}
const clean=()=>{
  const a=example()
  a.snapshot=structuredClone(a.expected)
  return a
}

test('a correct total can hide a corrupt individual balance',()=>{
  const a=example()
  const before=structuredClone(a)
  const result=study(a).check()
  assert.deepEqual(a,before)
  assert.deepEqual(result,study(a).check())
  assert.equal(result.decision,'repairable')
  assert(result.openingChanged && result.traceChanged)
  assert.equal(trial().decision,'repairable')
  assert.equal(study(clean()).check().decision,'clean')
})

test('refuse broken order, duplicate identities, tail loss and unsupported event versions',()=>{
  for(const edit of [
    r=>r.events.pop(),r=>r.events.reverse(),r=>r.events[1].seq=3,r=>r.events[1].id='start',
    r=>r.events[1].version=7,r=>r.events[2].action='open',r=>r.events[0].id=' ',
    r=>r.control.log_sha256=digest('substitution'),r=>r.control.versions.push(1),
    r=>r.steps=[],r=>r.snapshot.west=NaN,r=>r.expected.west=Number.MAX_SAFE_INTEGER+1
  ]){
    const r=example()
    edit(r)
    assert.throws(()=>pin(r))
  }
})

test('a disputed replay stops the migration callback',()=>{
  for(const part of ['rebuild','trace']){
    let writes=0
    const record=example()
    if(part==='trace')record.control.trace_sha256=digest('wrong')
    const h=study(record,()=>({
      ...desks(),...(part==='rebuild'?{rebuild:()=>record.snapshot}:{}),
      migrate(){writes++;throw new Error('unreachable')}
    }))
    assert.equal(h.check().decision,'review')
    assert.equal(h.first.trial,null)
    assert.equal(writes,0)
  }
})

test('no journal repair is credited for a transient effect or a later cold restart mismatch',()=>{
  const h=study(example(),()=>{
    const app=desks()
    return {...app,step(s,t){
      const step=app.step(s,t)
      if(t==='spend')step.effect='unrecorded'
      return step
    }}
  })
  assert.equal(h.check().decision,'review')
  const archive=clean()
  archive.snapshot.holder=archive.expected.holder='west'
  archive.events[2].action='open'
  archive.control.log_sha256=digest(archive.events)
  archive.control.trace_sha256=referenceTrace(desks(),archive.expected,archive.steps)
  const changed=()=>({...desks(),resume(s){if(s.west===0)s.west=1;return s}})
  const result=study(archive,changed).check()
  assert.equal(result.decision,'review')
  assert.match(result.reason,/cold restart/)
  assert.throws(()=>referenceTrace(changed(),archive.expected,archive.steps),/round-trip/)
})

test('migration must repeat, be idempotent and roll back exactly',()=>{
  for(const [reason,modify]of [
    [/repeatable/,app=>{let count=0;app.migrate=()=>++count===2 ? example().snapshot : example().expected}],
    [/idempotent/,app=>{app.migrate=s=>s.east===0 ? example().snapshot : example().expected}],
    [/Migrated/,app=>{app.migrate=s=>s}],
    [/Rollback/,app=>{app.rollback=s=>s}]
  ]){
    const result=study(example(),()=>{const app=desks();modify(app);return app}).check()
    assert.equal(result.decision,'review')
    assert.match(result.reason,reason)
  }
})

test('a rehearsal cannot change the archive even with destructive in-memory adapters',()=>{
  const record=example(), original=structuredClone(record)
  const h=study(record,()=>{
    const app=desks()
    return {...app,migrate(saved,events){
      const proposal=app.rebuild(events)
      saved.east=12
      events.length=0
      return proposal
    },rollback(output,backup){output.west=0;return backup}}
  })
  assert.equal(h.check().decision,'repairable')
  assert.deepEqual(record,original)
})

test('pinned inputs, provenance, complete receipts and an independent reviewer are mandatory',()=>{
  const h=study()
  assert.equal(compare(h.record,h.frozen,h.first).decision,'review')
  for(const key of ['actor','execution','environment','revision']){
    const s=study()
    s.second.meta[key]=['actor','execution'].includes(key) ? s.first.meta[key] : digest('drift')
    assert.equal(s.check().decision,'review')
  }
  h.second.direct.trace=digest('other')
  assert.equal(h.check().decision,'review')
  delete h.second.direct.stable
  assert.throws(h.check)
  const s=study()
  s.record.steps.reverse()
  assert.throws(s.check,/drift/)
  assert.throws(()=>rehearse(s.record,s.frozen,meta('new'),desks()),/drift/)
})

test('CLI handles strict JSON, detects rounded inputs and never prints archive values',t=>{
  const folder=mkdtempSync(join(tmpdir(),'restore-'))
  t.after(()=>rmSync(folder,{force:true,recursive:true}))
  const cli=fileURLToPath(new URL('../skills/proofclimb/scripts/hc.mjs',import.meta.url))
  const put=(file,data)=>{
    const target=join(folder,file)
    writeFileSync(target,typeof data==='string' ? data : JSON.stringify(data))
    return target
  }
  const run=(...args)=>spawnSync(process.execPath,[cli,'restore',...args],{encoding:'utf8'})
  const h=study(), data=put('case',h.record)
  const args=['check',data,h.frozen,put('a',h.first),put('b',h.second)]
  assert.equal(JSON.parse(run('pin',data).stdout).pin,h.frozen)
  const ok=run(...args)
  assert.equal(ok.status,0)
  assert(!ok.stdout.includes('west'))
  assert.equal(run(...args.slice(0,-1)).status,2)
  const raw=JSON.stringify(h.record)
  for(const [before,after]of [
    ['"seq":1','"seq":1.00000000000000001'],['"west":0','"west":1e-500'],
    ['"west":0','"west":1,"w\\u0065st":0']
  ]){
    put('case',raw.replace(before,after))
    assert.throws(()=>restore(...args),/canonical|Duplicate/)
  }
  assert.equal(run(...args).status,2)
})

test('a delayed wrong read after just one restart cannot hide between repeated restarts',()=>{
  const reference = desks()
  const faulty = {
    ...reference,
    resume(s){return {...s,since:0}},
    snapshot({since,...s}){return s},
    step(s,token){
      const row=reference.step(s,token)
      s.since=(s.since ?? 0)+1
      if (s.since===2 && token==='spend') row.effect='extra-credit'
      return row
    }
  }
  const record=clean()
  // Uninterrupted spend is third. A restart only after read-west makes it second.
  assert.throws(()=>referenceTrace(faulty,record.expected,record.steps),/round-trip/)
  const result=study(record,()=>faulty).check()
  assert.equal(result.decision,'review')
  assert.match(result.reason,/cold restart/)
})
