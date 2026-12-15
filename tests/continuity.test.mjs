import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { meter } from '../examples/continuity/meter.mjs'
import { generate, capture, continuity } from '../skills/proofclimb/scripts/continuity.mjs'
import { sourceSnapshot } from '../skills/proofclimb/scripts/run.mjs'

const example = new URL('../examples/continuity/', import.meta.url)
const policy = () => JSON.parse(readFileSync(new URL('policy.json',example)))
const cli = fileURLToPath(new URL('../skills/proofclimb/scripts/hc.mjs',import.meta.url))
const hash = c => c.repeat(64)
function study(t, variant='new') {
  const root = mkdtempSync(join(tmpdir(),'continuity-'))
  t.after(() => rmSync(root,{recursive:true,force:true}))
  copyFileSync(new URL('meter.mjs',example), join(root,'meter.mjs'))
  const spec = policy()
  function put(name,value) {
    const file = join(root,name+'.json')
    writeFileSync(file,JSON.stringify(value))
    return file
  }
  const policyFile = put('policy',spec)
  const revision = sourceSnapshot(root,spec.files).revision
  function record(actor,subject,rev=revision) {
    return capture(spec,{actor,revision:rev,execution:actor+'-run',suite:hash('a'),
      environment:hash('b')},meter('old'),subject)
  }
  const before = record('old',meter('old'),hash('c'))
  const expected = record('oracle',meter('new'),hash('d'))
  const author = record('author',meter(variant))
  const review = record('reviewer',meter(variant))
  const lockArgs = [policyFile,put('before',before),put('expected',expected)]
  const lock = continuity('lock',...lockArgs)
  const args = [...lockArgs,lock.lock_sha256,root,put('author',author),put('review',review)]
  const check = () => continuity('check',...args)
  return { root,spec,put,author,review,before,expected,lock,check,args,record }
}

test('traces have deterministic variations and all reader paths including rollback', () => {
  const a = generate(policy())
  assert.deepEqual(a,generate(policy()))
  for (const k of ['original','omit','repeat','swap','replace']) assert(a.paths.some(p=>p.mutation===k))
  for (const lane of ['fresh','resume','rebuild','rollback']) assert(a.paths.some(p=>p.lane===lane))
  assert.equal(new Set(a.paths.map(p=>p.id)).size,a.paths.length)
})

test('bind the exact merged source to a repeated public observation', t => {
  const s = study(t)
  assert.equal(s.check().decision,'matched')
  assert.equal(s.check().checked,generate(s.spec).observations)
  writeFileSync(join(s.root,'meter.mjs'),'// new merge')
  assert.throws(s.check,/revision/i)
})

test('a working feature can still lose its result across a later reset', t => {
  const s = study(t,'lost-credit')
  const r = s.check()
  assert.equal(r.decision,'reject')
  assert(r.failures.some(f => f.field==='after-reset'))
  assert(r.failures.some(f => f.lane==='resume' && f.step>0))
})

test('a counterexample can require an added follow-up that was absent in every primary path', t => {
  const s = study(t)
  const wrong = meter('new')
  const step = wrong.step
  wrong.step = (state,action) => {
    if (action === 'zero' && state.log.at(-1)==='bonus') state.used++
    return step(state,action)
  }
  const path = s.put('mutant',s.record('mutant',wrong,hash('e')))
  const probe = () => continuity('challenge',...s.args.slice(0,4),path)
  assert.equal(probe().decision,'exposed')
  assert.equal(probe().witness.mutation,'follow-up')
  assert.deepEqual(probe().witness.fields,['used'])
  s.put('mutant',s.record('mutant',meter('new'),hash('e')))
  assert.equal(probe().decision,'survived')
  assert.equal(probe().witness,null)
})

test('restore-only and rebuild-only failures are visible at the boundary', t => {
  const s = study(t)
  for (const [method,lane] of [['resume','resume'],['rebuild','rebuild']]) {
    const bad = meter('new')
    const read = bad[method]
    bad[method] = input => ({...read(input),paused:false})
    for (const who of ['author','review']) s.put(who,s.record(who,bad))
    const r = s.check()
    assert.equal(r.decision,'reject')
    assert(r.failures.every(f=>f.lane===lane))
    assert(r.failures.some(f=>f.step===0 && f.kind==='exception'))
  }
})

test('detect a format incompatible with the previous reader on rollback only', t => {
  const s = study(t)
  const bad = meter('new')
  bad.snapshot = state => JSON.stringify({...state,used:42})
  for (const who of ['author','review']) s.put(who,s.record(who,bad))
  const r = s.check()
  assert.equal(r.decision,'reject')
  assert(r.failures.every(f=>f.lane==='rollback' && f.kind==='preserve'))
})

test('an intermediate mismatch cannot be overwritten by a matching terminal value', t => {
  const s = study(t)
  const id = 'carry.0.fresh'
  for (const [who,data] of [['review',s.review],['author',s.author]]) {
    data.rows[id][1].used = 3
    s.put(who,data)
  }
  const r = s.check()
  assert.equal(r.differences,1)
  assert.equal(r.failures[0].action,'tick')
  assert.equal(r.failures[0].step,1)
})

test('reviewer disagreement and a missing observer never return matched', t => {
  const s = study(t)
  s.review.rows['carry.0.fresh'][0].balance = 3
  s.put('review',s.review)
  assert.equal(s.check().decision,'review')
  assert.equal(s.check().disagreements,1)
  s.review.rows['carry.0.resume'].pop()
  s.put('review',s.review)
  assert.throws(s.check,/checkpoints/)
})

test('reject copied identity, execution, wrong inputs, revision, suite or environment', t => {
  const s = study(t)
  for (const change of [{actor:s.author.actor},{execution:s.author.execution},{plan:hash('0')},
    {revision:hash('f')},{environment:hash('f')},{suite:hash('f')},{fixtures:{carry:hash('f')}}]) {
    s.put('review',{...s.review,...change})
    assert.throws(s.check)
  }
  s.put('review',s.review)
  s.put('author',{...s.author,actor:s.expected.actor})
  assert.throws(s.check,/independent/)
})

test('refuse an oracle that rewrites old exceptions or fails to demonstrate a requested change', t => {
  const s = study(t)
  const lock = () => continuity('lock',...s.args.slice(0,3))
  const wrong = structuredClone(s.expected)
  wrong.rows['carry.0.resume'][0].paused = false
  s.put('expected',wrong)
  assert.throws(lock,/preserved/)
  s.put('expected',{...s.expected,rows:s.before.rows})
  assert.throws(lock,/witness/)
  s.put('expected',{...s.expected,execution:'other'})
  assert.throws(s.check,/lock digest/)
})

test('malformed or skipped histories cannot silently lower coverage', () => {
  for (const edit of [
    p=>p.histories.push(p.histories[0]), p=>p.files.push('../escape'),
    p=>p.files.push(p.files[0]), p=>{p.histories[0].steps=[]},
    p=>p.histories[0].alternatives.unknown=['pick'], p=>delete p.checks.paused,
    p=>p.histories[0].extra=1,
    p=>p.histories=Array.from({length:24},(_,i)=>({...p.histories[0],id:'case-'+i}))
  ]) {
    const p = policy()
    edit(p)
    assert.throws(()=>generate(p))
  }
  const p = policy()
  p.rollback = false
  assert(!generate(p).paths.some(x => x.lane === 'rollback'))
})

test('fail closed on dropped values, extra fields and invalid legacy logs', t => {
  const s = study(t)
  for (const value of [undefined,NaN,Infinity,BigInt(3)]) {
    const m = meter('old')
    m.observe = () => ({used:value,paused:true,balance:0,'after-reset':null})
    assert.throws(()=>s.record('author',m))
  }
  const old = meter('old')
  old.log = () => []
  assert.throws(()=>capture(s.spec,{actor:'tester',execution:'tester-run',revision:hash('c'),
    environment:hash('a'),suite:hash('d')},old,meter('new')),/log/)
  s.review.rows['carry.0.resume'][0].unexpected = 1
  s.put('review',s.review)
  assert.throws(s.check,/checkpoint/)
})

test('CLI checks strict JSON and reports distinct exit statuses without printing payloads', t => {
  const s = study(t)
  const run = (...args) => spawnSync(process.execPath,[cli,'continuity',...args],{encoding:'utf8'})
  assert.equal(run('plan',s.args[0]).status,0)
  assert.equal(run('lock',...s.args.slice(0,3)).status,0)
  assert.equal(run('check',...s.args).status,0)
  for (const who of ['author','review']) {
    const data = s.record(who,meter('new'))
    data.rows['carry.0.resume'][0].balance = 'private raw input'
    s.put(who,data)
  }
  const bad = run('check',...s.args)
  assert.equal(bad.status,1)
  assert(!bad.stdout.includes('private raw input'))
  assert.equal(run('check',...s.args.slice(0,-1)).status,2)
  writeFileSync(s.args[0],'{"files":[], "f\\u0069les":[]}')
  const duplicate = run('plan',s.args[0])
  assert.equal(duplicate.status,2)
  assert.match(duplicate.stdout,/Duplicate/)
})

test('all selected merged files must exist even if the shared revision helper can describe deletions', t => {
  const s = study(t)
  s.spec.files.push('missing.mjs')
  const revision = sourceSnapshot(s.root,s.spec.files).revision
  for (const [name,version] of [['before','old'],['expected','new'],['author','new'],['review','new']]) {
    s.put(name,s.record(name,meter(version),revision))
  }
  s.put('policy',s.spec)
  s.args[3] = continuity('lock',...s.args.slice(0,3)).lock_sha256
  assert.throws(s.check,/Missing declared/)
})

test('capture cannot issue unreadable deep receipts or silently accept unsafe numeric fields', t => {
  const s = study(t)
  const m = meter('new')
  let value = {}
  for (let i=0;i<20;i++) value = [value]
  m.observe = () => ({used:value,paused:true,balance:0,'after-reset':null})
  assert.throws(()=>s.record('deep',m),/24 nested/)
  value = Number.MAX_SAFE_INTEGER+1
  assert.throws(()=>s.record('large',m),/unsafe numeric/)
  s.review.rows['carry.0.fresh'][0].balance=value
  s.put('review',s.review)
  assert.throws(s.check,/unsafe numeric/)
})
