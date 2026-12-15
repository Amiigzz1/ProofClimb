import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { linkSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { preflight } from '../skills/proofclimb/scripts/preflight.mjs'

const scripts = new URL('../skills/proofclimb/scripts/',import.meta.url)
const hash = value => createHash('sha256').update(value).digest('hex')
function sample(count = 2) {
  const variants = ['clean','baseline',...Array.from({length:count},(_,i) => 'fault-' + i)]
  return {schema_version:'1',runs:variants.map(variant => ({
    variant,revision:hash(variant),suite:hash('frozen suite'),environment:hash('runtime'),
    result:variant === 'clean' ? 'pass' : 'assertion'
  }))}
}
function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(),'proof preflight '))
  t.after(() => rmSync(folder,{recursive:true,force:true}))
  const file = join(folder,'before.json')
  function write(data) {
    writeFileSync(file,typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data))
  }
  return {file,folder,write,run(data) { write(data); return preflight(file) }}
}
function cli(script,status,...args) {
  const result = spawnSync(process.execPath,[fileURLToPath(new URL(script,scripts)),...args],{
    encoding:'utf8',timeout:15000
  })
  assert.equal(result.status,status,result.stdout + result.stderr)
  assert.equal(result.stderr,'')
  return JSON.parse(result.stdout)
}

test('preflight is registered, read-only and agrees with the standalone report', t => {
  const {file,folder,write} = fixture(t)
  const data = sample()
  data.runs[2].variant = 'missing.label'
  data.runs.reverse()
  write(data)
  const report = cli('hc.mjs',0,'preflight',file)
  assert.deepEqual(report,cli('preflight.mjs',0,file))
  assert.equal(report.decision,'ready')
  assert.equal(report.source_sha256,hash(JSON.stringify(data)))
  assert.deepEqual(report.summary,{clean:'pass',baseline:'assertion',isolation:'supplied',faultVariants:2})
  assert.deepEqual(report.issues,[])
  assert.deepEqual(readdirSync(folder),['before.json'])
  assert.equal(readFileSync(file,'utf8'),JSON.stringify(data))
  data.runs[0].result = 'pass'
  write(data)
  assert.deepEqual(cli('hc.mjs',2,'preflight',file).issues,[{cause:'missed-fault',variant:'fault-1'}])
  write('{"private text":broken}')
  const invalid = cli('hc.mjs',2,'preflight',file)
  assert.equal(invalid.summary,null)
  assert.doesNotMatch(JSON.stringify(invalid),/private text/)
  assert.equal(cli('hc.mjs',2,'preflight',file,'extra').decision,'review')
})

test('optional isolation is explicit and missing controls force review', t => {
  const {run} = fixture(t)
  const data = sample(0)
  const report = run(data)
  assert.equal(report.decision,'ready')
  assert.equal(report.summary.isolation,'missing')
  assert.match(report.limits.join(' '),/No isolated/)
  data.runs.pop()
  assert.deepEqual(run(data).issues,[{cause:'missing-run',variant:'baseline'}])
  data.runs = []
  const result = run(data)
  assert.equal(result.decision,'review')
  assert.deepEqual(result.causes,{'missing-run':2})
  assert.equal(result.summary.clean,null)
})

test('only one isolated variant can share the baseline revision, independent of input order', t => {
  const {run} = fixture(t)
  for (const [count,left,right,decision] of [
    [1,2,1,'ready'],[1,2,0,'review'],[0,0,1,'review'],[2,2,1,'review'],[2,2,3,'review']
  ]) {
    const data = sample(count)
    data.runs[left].revision = data.runs[right].revision
    const report = run(data)
    assert.equal(report.decision,decision)
    if (decision === 'review') assert.equal(report.causes['revision-reused'],1)
    data.runs.reverse()
    assert.deepEqual(run(data).issues,report.issues)
  }
})

test('each unexpected program result and either fingerprint drift gets an actionable issue', t => {
  const {run} = fixture(t)
  for (const [index,result,cause] of [[0,'assertion','clean-assertion'],[1,'pass','baseline-pass'],[2,'pass','missed-fault'],
    ...[0,1,2].flatMap(i => [[i,'error','error'],[i,'blocked','blocked']])]) {
    const data = sample()
    data.runs[index].result = result
    const report = run(data)
    assert.equal(report.decision,'review')
    assert.deepEqual(report.issues,[{cause,variant:data.runs[index].variant}])
  }
  const data = sample()
  data.runs[0].suite = hash('changed suite')
  data.runs[2].environment = hash('changed environment')
  assert.deepEqual(run(data).causes,{'suite-changed':1,'environment-changed':1})
})

test('rejects duplicates, ambiguous fields, candidate results and invalid fingerprints', t => {
  const {run} = fixture(t)
  for (const patch of [
    {variant:'candidate'},{variant:'clean'},{variant:'constructor'},{variant:'prototype'},{variant:'BAD'},
    {variant:'x'.repeat(65)},{result:'fail'},{result:true},{revision:hash('r').toUpperCase()},
    {suite:17},{environment:null},{command:'ignored'},{results:{symptom:'pass'}}
  ]) {
    const data = sample()
    Object.assign(data.runs[2],patch)
    assert.throws(() => run(data))
  }
  assert.throws(() => run({...sample(),schema_version:1}))
  assert.throws(() => run({...sample(),faults:[]}))
  assert.throws(() => run(JSON.stringify(sample()).replace('"result":','"re\\u0073ult":"error","result":')),/Duplicate/)
  assert.throws(() => run(Buffer.from([255])),/UTF-8/)
  assert.throws(() => run('['.repeat(5) + ']'.repeat(5)),/nest/)
  assert.throws(() => run(' '.repeat(1024 * 1024 + 1)),/1 MiB/)
})

test('the 64-fault and 100-issue limits retain full cause counts', t => {
  const {run,file,folder} = fixture(t)
  const data = sample(64)
  assert.equal(run(data).decision,'ready')
  for (const row of data.runs.slice(2)) {
    row.suite = hash('changed')
    row.result = 'blocked'
  }
  const result = run(data)
  assert.equal(result.issues.length,100)
  assert.equal(result.truncated,true)
  assert.equal(result.totalIssues,128)
  assert.deepEqual(result.causes,{'suite-changed':64,blocked:64})
  assert.throws(() => run(sample(65)),/66/)
  assert.throws(() => run({...sample(),runs:sample(65).runs.slice(2)}),/64/)
  assert.throws(() => preflight(folder),/regular/)
  linkSync(file,join(folder,'copy'))
  assert.throws(() => preflight(file),/regular/)
})

test('the documented example distinguishes a missed isolated fault from a broken control', t => {
  const {run} = fixture(t)
  const text = readFileSync(new URL('../references/preflight.md',scripts),'utf8')
  const example = JSON.parse(text.split(/```json/)[1].split(/```/)[0])
  assert.equal(run(example).decision,'ready')
  example.runs.find(row => row.variant === 'label').result = 'pass'
  assert.deepEqual(run(example).causes,{'missed-fault':1})
})
