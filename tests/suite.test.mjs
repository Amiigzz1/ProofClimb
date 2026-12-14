import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { fingerprint } from '../skills/proofclimb/scripts/panel.mjs'
const cli=fileURLToPath(new URL('../skills/proofclimb/scripts/hc.mjs',import.meta.url))
function hc(code,...args) {
  const r=spawnSync(process.execPath,[cli,...args],{encoding:'utf8',maxBuffer:1024*1024*4})
  assert.equal(r.status,code,r.stdout+'\n'+r.stderr)
  return r.stdout.startsWith('<!doctype')? r.stdout:JSON.parse(r.stdout)
}
function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'hc-suite-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const root=join(dir,'app')
  mkdirSync(root)
  writeFileSync(join(root,'policy.js'),'export function select(row) {\n  if (row.active && row.team_id) return true\n  return false\n}')
  writeFileSync(join(root,'report.sql'),'SELECT team_id FROM tickets')
  return {dir,root,run:join(dir,'private')}
}

test('a local survey creates independent role briefs, an adaptive plan and a dashboard without touching source',t=>{
  const {root,run}=setup(t)
  const before=fingerprint(root)
  const args=['policy.js','افحص ارتباط القاعدة بالتقرير']
  hc(2,'survey',root,join(root,'scratch'),...args)
  const draft=hc(0,'survey',root,run,...args)
  assert.equal(draft.decision,'draft')
  assert.ok(draft.assignments.includes('dependency'))
  assert.ok(draft.ready.includes('relationships'))
  assert.ok(readdirSync(run).includes('links.json'))
  const saved=fingerprint(run)
  hc(2,'survey',root,run,...args)
  assert.equal(hc(0,'team',run,'--brief','logic').revision,draft.revision)
  const candidates=hc(2,'rules',run,'team_id','active')
  assert.equal(candidates.rules[0].location,'policy.js:2')
  assert.equal(candidates.rules[0].score,2)
  assert.match(hc(0,'overview',root,run,'--ar'),/lang="ar"/)
  assert.equal(fingerprint(root),before)
  assert.equal(fingerprint(run),saved)
})

test('policy comparisons show observed behavior, unknown locations and divergence separately',t=>{
  const {root,run}=setup(t)
  hc(0,'survey',root,run,'policy.js','Verify current rule')
  const {basis}=hc(0,'team',run,'--brief','logic')
  const id='rule:policy.js:2'
  const write=(key,data)=>writeFileSync(join(run,key+'.json'),JSON.stringify(data))
  write('result',{actual:false})
  write('findings',[{basis,role:'logic',reviewer:'examiner',findings:[
    {claim:id,value:false,status:'conditional',evidence:['result.json']}]}])
  write('findings',hc(0,'team',run,'--pin','findings'))
  write('policy',{[id]:true, 'rule:missing.js:9':true})
  const mismatched=hc(2,'rules',run)
  assert.equal(mismatched.rules[0].observed,false)
  assert.equal(mismatched.rules[0].status,'conditional')
  assert.equal(mismatched.rules[0].comparison,'different')
  assert.equal(mismatched.unlocated[0],'rule:missing.js:9')
  write('policy',{[id]:false})
  assert.equal(hc(0,'rules',run).rules[0].comparison,'matches')
})

test('offline benchmark compares identical fixtures and refuses incomparable previous measurements', t=>{
  const {dir}=setup(t)
  const first=hc(0,'benchmark')
  assert.equal(first.passed,first.total)
  assert.ok(first.total>=12)
  assert.equal(first.metrics.recoverySuccess,1)
  const file=join(dir,'before.json')
  writeFileSync(file,JSON.stringify(first))
  const second=hc(0,'benchmark','--against',file)
  assert.equal(second.delta.discoveryRecall,0)
  assert.deepEqual(second.regressions,[])
  assert.deepEqual(second.results,first.results)
  writeFileSync(file,JSON.stringify({...first,suite:'another'}))
  assert.equal(hc(2,'benchmark','--against',file).decision,'pending')
})
