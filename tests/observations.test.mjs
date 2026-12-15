import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { learnRelations } from '../skills/proofclimb/scripts/observations.mjs'

const measure=(i)=>({id:'row-'+i,group:'batch-'+i,values:{base:i,fee:2*i,total:3*i}})
const rows=()=>({discovery:[1,2,3,4].map(measure),validation:[5,6,7,8].map(measure)})
const sum=data=>learnRelations(data).rules.find(x=>x.kind==='sum')
test('infer an exact relation, retain field names and require contract review',()=>{
  const result=learnRelations(rows())
  assert.equal(result.decision,'review')
  assert.equal(sum(rows()).result,'candidate')
  assert.deepEqual(sum(rows()).fields,['base','fee','total'])
  assert.ok(result.rules.some(x=>x.kind==='lessOrEqual'))
})
test('a real contradiction takes priority over an earlier unknown value',()=>{
  const x=rows()
  x.validation[0].values.total=null
  assert.equal(sum(x).result,'inconclusive')
  x.validation[3].values.total++
  const rule=sum(x)
  assert.equal(rule.result,'contradicted')
  assert.equal(rule.first,'row-8')
  assert.equal(rule.unknown,1)
  assert.equal(rule.contradictions,1)
})
test('constants and incomplete records cannot establish shared rules',()=>{
  const x=rows()
  for(const r of [...x.discovery,...x.validation])r.values={a:1,b:1,c:[r.id,null],d:[r.id,null]}
  assert.deepEqual(learnRelations(x).rules,[])
  for(const r of x.discovery)r.values={a:[r.id],b:[r.id]}
  for(const r of x.validation)r.values={a:[1],b:[1]}
  assert.equal(learnRelations(x).rules[0].result,'inconclusive')
})
test('exclude overlap, inconsistent fields and padded group IDs',()=>{
  for(const change of [{group:'batch-1'},{group:'batch-1 '},{id:'row-3'},{values:{a:1,b:2}}]){
    const x=rows()
    Object.assign(x.validation[2],change)
    assert.throws(()=>learnRelations(x))
  }
  const x=rows()
  x.validation[2].group=x.validation[0].group
  assert.throws(()=>learnRelations(x))
})
test('observations CLI keeps incompatible data under review',t=>{
  const root=mkdtempSync(join(tmpdir(),'observation-check-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const f=join(root,'rows.json')
  const cli=fileURLToPath(new URL('../skills/proofclimb/scripts/hc.mjs',import.meta.url))
  const run=()=>spawnSync(process.execPath,[cli,'observations',f],{encoding:'utf8'})
  writeFileSync(f,JSON.stringify(rows()))
  const good=run()
  assert.equal(good.status,0)
  assert.deepEqual(JSON.parse(good.stdout),learnRelations(rows()))
  writeFileSync(f,'not-json')
  const bad=run()
  assert.equal(bad.status,2)
  assert.equal(JSON.parse(bad.stdout).decision,'review')
})
test('avoid coercion and rounded sums',()=>{
  const x=rows()
  x.validation[1].values.total='18'
  assert.equal(sum(x).result,'inconclusive')
  x.validation[0].values.base=Number.MAX_SAFE_INTEGER
  assert.equal(sum(x).unknown,2)
})
test('an equality assumption can be ruled out by a fresh group',()=>{
  const x=rows()
  for(const r of x.discovery)r.values.fee=r.values.base
  const result=learnRelations(x).rules.find(r=>r.kind==='equal')
  assert.equal(result.contradictions,4)
  assert.equal(result.result,'contradicted')
})
