import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { traceOrigins } from '../skills/proofclimb/scripts/origins.mjs'
import { checkPairs } from '../skills/proofclimb/scripts/pairs.mjs'
import { infer } from '../skills/proofclimb/scripts/infer.mjs'
import { generate } from '../skills/proofclimb/scripts/continuity.mjs'
import { desks } from '../examples/continuity/desks.mjs'

const data = (id,actor,activity,direct=[],indirect=[])=>({id,actor,activity,direct,indirect})
const records = [
  data('v1','west','stamp'),data('v2','east','move',['v1']),
  data('v3','east','settle',['v1'],['v2']),data('v4','audit','east',['v3'])
]
const pairs = [{id:'first',source:['stamp','west'],followup:['stamp','move','west']}]
const equal = (a,b)=>a===b

test('credit retains the original writer even when the approver and paying desk differ',()=>{
  const r = traceOrigins(records,'v3')
  assert.deepEqual(r.roots,{direct:['v1'],indirect:['v1']})
  assert.deepEqual(r.downstream,['v4'])
  assert.equal(r.ancestry[0].actor,'west')
  assert.deepEqual(traceOrigins(records,'v1').downstream,['v2','v3','v4'])
  assert.notEqual(r.pin,traceOrigins(records,'v2').pin)
  assert.notEqual(r.pin,traceOrigins(records.map(x=>({...x,actor:'east'})),'v3').pin)
  const isolated = traceOrigins([...records,data('v5','desk','stamp',[],['v3'])],'v5')
  assert.deepEqual(isolated.roots,{direct:['v5'],indirect:['v1']})
})
test('an output with many revisions has bounded iterative traversal',()=>{
  const log = Array.from({length:8192},(_,i)=>data('r'+i,'desk','stamp',i?['r'+(i-1)]:[]))
  const r = traceOrigins(log,'r8191')
  assert.deepEqual(r.roots.direct,['r0'])
  assert.equal(r.ancestry.length,8192)
  assert.throws(()=>traceOrigins(log.concat(records),'r0'))
})
test('unknown, repeated, cyclic or forward references never produce a trusted history',()=>{
  for (const rows of [[...records,records[0]],records.slice(1),[records[1],records[0]],
    [data('v1','desk','stamp',['v1'])],[records[0],data('v2','desk','stamp',['v1','v1'])]])
    assert.throws(()=>traceOrigins(rows,'v1'))
  assert.throws(()=>traceOrigins(records,'unknown'))
})
test('two sides run independently in both orders with a separate domain predicate',()=>{
  const run = version=>actions=>{
    const model = desks(version)
    let state = model.initial()
    for (const a of actions) state = model.step(state,a).state
    return model.observe(state,actions.at(-1)).credit
  }
  const good = checkPairs(pairs,run('new'),equal)
  assert.equal(good.decision,'satisfied')
  assert.equal(good.pin,checkPairs(pairs,run('new'),equal).pin)
  const wrong = checkPairs(pairs,run('misassigned'),equal)
  assert.equal(wrong.decision,'violated')
  assert.equal(wrong.failed,1)
  assert.notEqual(good.pin,wrong.pin)
  assert.notEqual(wrong.results[0].outputs[0],wrong.results[0].outputs[1])
})
test('unstable results, guards or predicates remain unresolved',()=>{
  let n=0
  for (const report of [checkPairs(pairs,()=>++n,equal),checkPairs(pairs,()=>1,()=>!!(++n%2)),
    checkPairs(pairs,()=>1,equal,()=>!!(++n%2))]) {
    assert.equal(report.decision,'review')
    assert.equal(report.unstable,1)
    assert.equal(report.checked,0)
  }
  const empty=checkPairs(pairs,()=>assert.fail('skipped'),equal,()=>false)
  assert.equal(empty.skipped,1)
  assert.equal(empty.decision,'review')
  const mixed=checkPairs([...pairs,{...pairs[0],id:'second'}],a=>a.length,equal,p=>p.id==='first')
  assert.equal(mixed.decision,'violated')
  assert.equal(mixed.skipped,1)
})
test('unsafe numeric identities, lossy projections and invalid pairs fail explicitly',()=>{
  for (const t of [NaN,undefined,Infinity,-0,{items:[2**53]},'é'.repeat(33000),Promise.resolve(1)])
    assert.throws(()=>checkPairs(pairs,()=>t,equal))
  assert.equal(checkPairs(pairs,a=>a.length===2?'9007199254740992':'9007199254740993',equal).failed,1)
  assert.throws(()=>checkPairs(pairs,()=>1,()=>1))
  for(const items of [[],[...pairs,...pairs],[{...pairs[0],source:pairs[0].followup}],
    [{...pairs[0],source:['bad token']}],new Array(2)])
    assert.throws(()=>checkPairs(items,()=>true,equal))
})

const root = fileURLToPath(new URL('../examples/continuity/',import.meta.url))
const policy = JSON.parse(readFileSync(new URL('../examples/continuity/transfer.json',import.meta.url)))
const adapter = desks('new')
const keep = {maxPaths:280,maxActions:2400}
const run = relations=>infer(root,policy,{adapter,keep,relations})
const ordered = {limit:16,records,output:'v3',executions:['a','b','c','d']}
test('ordering probes use distinct executions and expose source, follow-up and exact-cut coverage',()=>{
  const result=run(ordered)
  assert.equal(result.decision,'proposed')
  const plan=generate(result.policy)
  assert.deepEqual(plan.paths.slice(0,160),generate(policy).paths)
  assert.deepEqual(result,run(ordered))
  assert.equal(result.relations.originPin,traceOrigins(records,'v3').pin)
  assert.ok(result.relations.cases.some(c=>c.id.startsWith('revision-order')))
  assert.equal(result.relationCoverage.length,result.relations.cases.length)
  assert.ok(result.relationCoverage.some(c=>c.followup))
  for(const [i,item] of result.relationCoverage.entries()){
    const c=result.relations.cases[i]
    for(const name of ['source','followup']){
      const found=plan.paths.find(p=>p.lane==='fresh' && c[name].every((a,j)=>p.steps[j]===a))
      assert.equal(item[name],found?.id ?? null)
    }
    if(item.fixture) assert.deepEqual(plan.paths.find(p=>p.fixture===item.fixture && p.lane==='fresh').steps,c.followup)
  }
  const small=run({limit:1})
  assert.ok(small.relations.omitted>0)
  assert.equal(small.relations.cases.length,1)
})
test('two fields in one transaction count once, two successive stamps stay distinct',()=>{
  const input = {records:[records[0],data('copy','west','stamp'),data('summary','desk','settle',['v1','copy'])],
    output:'summary',executions:['a','a','b']}
  const probe = data=>run(data).relations.cases.find(c=>c.id.startsWith('revision-order'))
  assert.deepEqual(probe(input).source,['stamp','settle'])
  assert.deepEqual(probe({...input,executions:['a','b','c']}).source,['stamp','stamp','settle'])
  for(const ids of [[],['a','b','a'],['a','b','b'],['a',null,'b']])
    assert.throws(()=>run({...input,executions:ids}))
})
test('reject incomplete settings and untrusted planning',()=>{
  for(const opt of [null,{limit:0},{limit:65},{output:'v3'},{records},{executions:[]},{records,output:'v1'},{typo:1}])
    assert.throws(()=>run(opt))
  assert.throws(()=>infer(root,policy,{relations:{}}))
})
