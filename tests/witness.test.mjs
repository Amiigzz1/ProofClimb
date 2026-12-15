import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { linkSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { witness } from '../skills/proofclimb/scripts/witness.mjs'

const scripts = new URL('../skills/proofclimb/scripts/',import.meta.url)
const hash = value => createHash('sha256').update(value).digest('hex')
function sample(count = 2) {
  const faults = Array.from({length:count}, (_, i) => ({id:'fault-' + i,check:'symptom-' + i}))
  const runs = ['baseline','clean',...faults.map(f => f.id),'candidate'].map(variant => ({
    variant,revision:hash(variant),suite:hash('checks'),environment:hash('runtime'),
    results:{guard:'pass',...Object.fromEntries(faults.map(f =>
      [f.check,variant === 'baseline' || variant === f.id ? 'assertion' : 'pass']))}
  }))
  return {schema_version:'1',faults,guards:['guard'],runs}
}
function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(),'proof witness '))
  t.after(() => rmSync(folder,{recursive:true,force:true}))
  const file = join(folder,'matrix.json')
  function write(data) {
    writeFileSync(file,typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data))
  }
  return {file,folder,write}
}
function cli(script,code,...args) {
  const run = spawnSync(process.execPath,[fileURLToPath(new URL(script,scripts)),...args],{
    encoding:'utf8',timeout:15000
  })
  assert.equal(run.status,code,run.stdout + run.stderr)
  assert.equal(run.stderr,'')
  return JSON.parse(run.stdout)
}

test('read-only hc and standalone witness agree on success, incomplete evidence and invalid input', t => {
  const {file,folder,write} = fixture(t)
  const data = sample()
  data.runs.reverse()
  write(data)
  const result = cli('hc.mjs',0,'witness',file)
  assert.deepEqual(result,cli('witness.mjs',0,file))
  assert.equal(result.decision,'pass')
  assert.equal(result.source_sha256,hash(JSON.stringify(data)))
  assert.deepEqual(result.summary,{faults:2,discriminated:2,witnessed:2,guards:1,guardsPassed:1})
  assert.deepEqual(result.issues,[])
  assert.deepEqual(readdirSync(folder),['matrix.json'])
  assert.equal(readFileSync(file,'utf8'),JSON.stringify(data))
  data.runs[0].results['symptom-1'] = 'assertion'
  write(data)
  const failure = cli('hc.mjs',2,'witness',file)
  assert.deepEqual(failure,cli('witness.mjs',2,file))
  assert.equal(failure.decision,'review')
  assert.equal(failure.summary.discriminated,2)
  assert.equal(failure.summary.witnessed,1)
  assert.equal(failure.causes['candidate-assertion'],1)
  write('{"do-not-echo":bad}')
  const invalid = cli('hc.mjs',2,'witness',file)
  assert.equal(invalid.summary,null)
  assert.doesNotMatch(JSON.stringify(invalid),/do-not-echo/)
  assert.equal(cli('hc.mjs',2,'witness',file,'extra').decision,'review')
})

function runner(t) {
  const {file,write} = fixture(t)
  return data => {
    write(data)
    return witness(file)
  }
}

test('the documented example passes and its single suggested change exposes a missing witness', t => {
  const text = readFileSync(new URL('../references/witness.md',scripts),'utf8')
  const matrix = JSON.parse(text.split('```json')[1].split('```')[0])
  const run = runner(t)
  assert.equal(run(matrix).decision,'pass')
  matrix.runs.find(row => row.variant === 'label').results.unit = 'pass'
  const result = run(matrix)
  assert.equal(result.summary.witnessed,1)
  assert.deepEqual(result.issues,[{cause:'missed-fault',variant:'label',check:'unit'}])
})

test('a green candidate cannot rescue a check that misses one symptom or fires for the wrong fault', t => {
  const run = runner(t)
  const data = sample()
  data.runs[3].results['symptom-1'] = 'pass'
  let result = run(data)
  assert.equal(result.decision,'review')
  assert.deepEqual(result.causes,{'missed-fault':1})
  assert.equal(result.summary.witnessed,1)
  assert.equal(result.faults[1].discriminated,false)
  assert.equal(result.faults[1].candidatePassed,true)
  data.runs[3].results['symptom-0'] = 'assertion'
  result = run(data)
  assert.equal(result.summary.witnessed,0)
  assert.equal(result.causes['cross-assertion'],1)
  data.runs[0].results['symptom-1'] = 'pass'
  data.runs[1].results['symptom-0'] = 'assertion'
  data.runs[4].results.guard = 'assertion'
  result = run(data)
  assert.equal(result.causes['baseline-pass'],1)
  assert.equal(result.causes['clean-assertion'],1)
  assert.equal(result.causes['guard-assertion'],1)
  assert.equal(result.summary.guardsPassed,0)
})

test('setup errors and unobserved checks never supply a red or green signal', t => {
  const run = runner(t)
  const data = sample()
  data.runs[0].results['symptom-0'] = 'error'
  data.runs[3].results['symptom-1'] = 'blocked'
  data.runs[4].results['symptom-0'] = 'blocked'
  const result = run(data)
  assert.equal(result.decision,'review')
  assert.deepEqual(result.causes,{error:1,blocked:2})
  assert.equal(result.faults[0].candidatePassed,null)
  assert.equal(result.summary.discriminated,0)
  assert.equal(result.summary.witnessed,0)
})

test('missing rows, suite drift, renamed checks and environment drift invalidate comparisons', t => {
  const run = runner(t)
  for (const [cause,mutate] of [
    ['missing-run',d => d.runs.splice(3,1)],
    ['suite-changed',d => { d.runs[4].suite = hash('changed') }],
    ['environment-changed',d => { d.runs[1].environment = hash('different') }],
    ['unexpected-check',d => { d.runs[2].results.other = 'pass' }],
    ['missing-check',d => { delete d.runs[1].results.guard }],
    ['revision-reused',d => { d.runs[3].revision = d.runs[2].revision }],
    ['revision-reused',d => { d.runs[4].revision = d.runs[0].revision }]
  ]) {
    const data = sample()
    mutate(data)
    const result = run(data)
    assert.equal(result.decision,'review',cause)
    assert.ok(result.causes[cause],cause)
    assert.equal(result.summary.witnessed,0,cause)
  }
})

test('a single isolated fault can replay baseline and an exact restoration can equal clean', t => {
  const run = runner(t)
  const data = sample(1)
  data.runs[2].revision = data.runs[0].revision
  data.runs[3].revision = data.runs[1].revision
  data.guards = []
  for (const row of data.runs) delete row.results.guard
  assert.equal(run(data).decision,'pass')
  data.runs[2].results['symptom-0'] = 'pass'
  assert.equal(run(data).decision,'review')
})

test('duplicate names, runs, keys, ambiguous outcomes and unrecognized fields are invalid', t => {
  const run = runner(t)
  for (const mutate of [
    d => { d.schema_version = 1 },
    d => { d.faults = [] },
    d => { d.faults[0].id = 'clean' },
    d => { d.faults[1].id = d.faults[0].id },
    d => { d.faults[1].check = d.faults[0].check },
    d => { d.guards.push('symptom-1') },
    d => { d.guards.push('Guard') },
    d => { d.guards.push('__proto__') },
    d => { d.runs[1].variant = 'baseline' },
    d => { d.runs[1].variant = 'other' },
    d => { d.runs[0].results.guard = 'fail' },
    d => { d.runs[0].results.guard = true },
    d => { d.runs[0].revision = 'not-a-digest' },
    d => { d.runs[0].suite = null },
    d => { d.runs[0].command = 'ignored' }
  ]) {
    const data = sample()
    mutate(data)
    assert.throws(() => run(data),undefined,String(mutate))
  }
  const encoded = JSON.stringify(sample()).replace('"guard":"pass"','"guard":"error","\\u0067uard":"pass"')
  assert.throws(() => run(encoded),/Duplicate/)
})

test('input and issue limits are enforced without losing cause counts', t => {
  const run = runner(t)
  const data = sample(64)
  assert.equal(run(data).summary.witnessed,64)
  for (const row of data.runs) for (const name in row.results) row.results[name] = 'error'
  const report = run(data)
  assert.equal(report.totalIssues,67 * 65)
  assert.equal(report.causes.error,report.totalIssues)
  assert.equal(report.issues.length,100)
  assert.equal(report.truncated,true)
  assert.throws(() => run(sample(65)),/64/)
  assert.throws(() => run({...sample(),guards:Array.from({length:127},(_,i) => 'g' + i)}),/128/)
  assert.throws(() => run('['.repeat(9) + ']'.repeat(9)),/nest/)
  assert.throws(() => run(Buffer.from([255])),/UTF-8/)
  assert.throws(() => run(' '.repeat(1024 * 1024 + 1)),/1 MiB/)
})

test('directories and multiply linked reports are refused', t => {
  const {folder,file,write} = fixture(t)
  write(sample())
  assert.throws(() => witness(folder),/regular/)
  linkSync(file,join(folder,'copy'))
  assert.throws(() => witness(file),/regular/)
})
