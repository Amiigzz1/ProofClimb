import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { contrast, generate } from '../skills/proofclimb/scripts/contrast.mjs'

const scripts = fileURLToPath(new URL('../skills/proofclimb/scripts/',import.meta.url))
const hc = join(scripts,'hc.mjs')
const sample = () => ({
  schema_version:'1',
  axes:{priority:[false,true],limit:[1,2],tag:[null,'x'],direction:['asc','desc']},
  exclude:[{limit:1,priority:true}]
})
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),'contrast-'))
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  function put(name,v) {
    const f = join(dir,name+'.json')
    writeFileSync(f,typeof v === 'string' ? v : JSON.stringify(v))
    return f
  }
  const file = put('spec',sample())
  const plan = contrast('generate',file)
  const values = Object.fromEntries(plan.cases.map(c => [c.id,{result:[c.input.tag,c.input.limit]}]))
  const expected = {plan_sha256:plan.plan_sha256,authority:'approved examples',values}
  const observed = {plan_sha256:plan.plan_sha256,revision:'a'.repeat(64),values:structuredClone(values)}
  return {dir,file,plan,put,expected,observed,
    check:() => contrast('check',file,put('want',expected),put('got',observed))}
}
test('domain enumeration covers feasible combinations and directly comparable cases', () => {
  const a = generate(sample())
  assert.deepEqual(a,generate(sample()))
  assert.equal(a.coverage.feasible,12)
  assert.equal(a.coverage.excluded,4)
  assert.equal(a.coverage.interactions,23)
  assert.equal(a.coverage.covered,23)
  assert.equal(a.coverage.untested,0)
  assert.equal(a.coverage.unpaired.length,0)
  assert.equal(new Set(a.cases.map(c => JSON.stringify(c.input))).size,12)
  const byId = new Map()
  for (const c of a.cases) {
    assert.ok(!(c.input.limit === 1 && c.input.priority))
    if (c.compare) {
      const other = byId.get(c.compare.to)
      assert.deepEqual(Object.keys(c.input).filter(k => c.input[k] !== other[k]),[c.compare.field])
    }
    byId.set(c.id,c.input)
  }
})
test('3-way coverage counts projections of feasible full rows, including indirect exclusions', () => {
  const spec = sample()
  spec.strength = 3
  spec.exclude.push({limit:2,tag:'x'})
  const plan = generate(spec)
  const groups = ['priority','limit','tag','direction'].map(omit => Object.keys(spec.axes).filter(k => k !== omit))
  const expected = groups.reduce((n,keys) => n+new Set(plan.cases.map(c => JSON.stringify(keys.map(k => c.input[k])))).size,0)
  assert.equal(plan.coverage.interactions,expected)
  assert.equal(plan.coverage.covered,expected)
  assert.ok(!plan.cases.some(c => c.input.priority && c.input.tag === 'x'))
})
test('a budget never converts pair coverage into proof of all rows', () => {
  const small = generate({...sample(),budget:1})
  assert.equal(small.coverage.selected,1)
  assert.equal(small.coverage.untested,11)
  assert.equal(small.coverage.missed_values.length,4)
  assert.equal(small.coverage.missing_examples.length,10)
  for (const gap of small.coverage.missing_examples) {
    assert.ok(Object.entries(gap).some(([k,v]) => small.cases[0].input[k] !== v))
  }
  const fullPairs = generate({...sample(),budget:10})
  assert.equal(fullPairs.coverage.interactions,fullPairs.coverage.covered)
  assert.equal(fullPairs.coverage.untested,2)
})
test('typed values, including absence and zero, remain distinct and exclusions are visible', () => {
  const spec = {schema_version:'1',axes:{x:[false,0,'0',null],y:['a','b']},exclude:[{x:'0'}]}
  const plan = generate(spec)
  assert.equal(plan.cases.length,6)
  assert.deepEqual(plan.coverage.unavailable,[{field:'x',value:'0'}])
  assert.equal(plan.coverage.covered,6)
})
test('malformed domains and expensive expansions fail before selection', () => {
  for (const changes of [
    {exclude:[{}]},{strength:4},{strength:1},{budget:129},{budget:0},{typo:2},{exclude:[{other:1}]},
    {axes:{a:[1,1],b:[0,1]}},{axes:{a:[{},true],b:[0,1]}},{axes:{a:[0,1],constructor:[0,1]}},
    {exclude:[{priority:true},{priority:false}]},
    {axes:Object.fromEntries(Array.from({length:10},(_,i)=>['x'+i,[1,2,3]]))}
  ]) assert.throws(() => generate({...sample(),...changes}))
})
test('comparison uses independent values and identities without echoing evidence',t => {
  const {check,expected,observed} = fixture(t)
  assert.equal(check().decision,'matched')
  observed.values.c001 = 'private comparison value'
  delete observed.values.c002
  const result = check()
  assert.equal(result.decision,'mismatch')
  assert.deepEqual(result.failed,['c001'])
  assert.deepEqual(result.missing,['c002'])
  assert.ok(!JSON.stringify(result).includes('private comparison value'))
  observed.values.c001 = expected.values.c001
  assert.equal(check().decision,'incomplete')
  expected.values.unknown = 2
  assert.throws(check,/case IDs/)
})
test('case identity binds ordering, exclusions, budget and typed input', t => {
  const {file,check,put,observed} = fixture(t)
  const original = readFileSync(file)
  put('spec',{...sample(),budget:25})
  assert.throws(check,/different plan/)
  writeFileSync(file,original)
  observed.revision = 'unverified'
  assert.throws(check,/revision/)
})
test('CLI accepts a held expectation file and refuses duplicate keys and missing evidence',t => {
  const {file,put,expected,observed} = fixture(t)
  const invoke = (...args) => spawnSync(process.execPath,[hc,'contrast',...args],{encoding:'utf8'})
  const result = invoke('generate',file)
  assert.equal(result.status,0,result.stderr)
  assert.equal(JSON.parse(result.stdout).plan_sha256,expected.plan_sha256)
  const e = put('expect',expected)
  assert.equal(invoke('check',file,e,put('seen',observed)).status,0)
  delete observed.values.c001
  const pending = invoke('check',file,e,put('seen',observed))
  assert.equal(pending.status,2)
  assert.equal(JSON.parse(pending.stdout).decision,'incomplete')
  const bad = put('bad','{"schema_version":"1","axes":{"a":[0,1],"\\u0061":[2,3],"b":[1,2]}}')
  const dup = invoke('generate',bad)
  assert.equal(dup.status,2)
  assert.match(JSON.parse(dup.stdout).reason,/Duplicate/)
})

test('the pagination demo exposes both directions and verifies the complete repair', () => {
  const demo = fileURLToPath(new URL('../examples/contrast/demo.mjs',import.meta.url))
  const result = spawnSync(process.execPath,[demo],{encoding:'utf8'})
  assert.equal(result.status,0,result.stderr)
  const report = JSON.parse(result.stdout)
  assert.equal(report.cases,24)
  assert.equal(report.after,'matched')
  assert.equal(report.failedInputs.length,4)
  assert.deepEqual(new Set(report.failedInputs.map(c => c.direction)),new Set(['ascending','descending']))
})
