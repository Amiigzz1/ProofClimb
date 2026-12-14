#!/usr/bin/env node
// A complete local run over a throwaway lending service. No existing application is touched.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { graph } from '../../skills/proofclimb/scripts/graph.mjs'
import { team,adapt } from '../../skills/proofclimb/scripts/team.mjs'
import { rules } from '../../skills/proofclimb/scripts/rules.mjs'
import { memory } from '../../skills/proofclimb/scripts/memory.mjs'
import { benchmark } from '../../skills/proofclimb/scripts/benchmark.mjs'
import { plan } from '../../skills/proofclimb/scripts/plan.mjs'
import { recorder,runtime } from '../../skills/proofclimb/scripts/runtime.mjs'
import { runLab } from '../../skills/proofclimb/scripts/lab.mjs'
import { htmlDashboard } from '../../skills/proofclimb/scripts/dashboard.mjs'

const arabic = process.argv.includes('--ar')
const tr = (en,ar)=>arabic ? ar : en
const dir = mkdtempSync(join(tmpdir(),'proofclimb-study-'))
const app = join(dir,'site'), run = join(dir,'run')
const cli = fileURLToPath(new URL('../../skills/proofclimb/scripts/hc.mjs',import.meta.url))
const put=(name,data)=>writeFileSync(join(run,name),JSON.stringify(data,null,2))
function hc(code,...args) {
  const result=spawnSync(process.execPath,[cli,...args],{encoding:'utf8'})
  assert.equal(result.status,code,result.stdout+result.stderr)
  return JSON.parse(result.stdout)
}
const source = (desk,receipt) => `export function move(loan, next, queue) {
  if (!loan.active || loan.desk_id === next) return
  loan.desk_id = next
  ${receipt ? 'loan.issuing_id = next' : ''}
  queue.enqueue(${desk})
}
`
const broken=source('loan.issuing_id',false)
const regression=source('next',true)
const fixed=source('loan.desk_id',false)
const file='transfer.mjs'
const fields=['issuing_id']
const initial=()=>({active:true,desk_id:'west',issuing_id:'west'})
const objective=tr('Library transfer · Notify the current desk and preserve the original receipt',
  'نقل عضوية المكتبة مع الحفاظ على الإيصال وتوجيه التذكير للفرع الحالي')
const notify=tr('Current desk receives the reminder','التذكير يصل للفرع الحالي')
const original=tr('Historical receipt stays with the issuing desk','الإيصال يظل للفرع الأصلي')
const label=tr('Only one job is queued','مهمة واحدة في قائمة الانتظار')
const correct={ [notify]:true,[original]:true,[label]:true }
const edit=body=>writeFileSync(join(app,file),body)
const loadMove=async version=>(await import(pathToFileURL(join(app,file)).href+'?round='+version)).move
async function observe(id,revision) {
  const map=graph(app,file,fields)
  const collect=recorder(map.revision)
  const move=await loadMove(id)
  const loan=initial(),jobs=[]
  const enqueue=collect.wrap(file,'queue','queue.enqueue',value=>jobs.push(value))
  collect.wrap(file,'write','loan.desk_id',move,()=>loan.desk_id)(loan,'east',{enqueue})
  const check=runtime(map,collect.packet())
  assert.equal(check.decision,'covered')
  const result={ [notify]:jobs[0]==='east',[original]:loan.issuing_id==='west',[label]:jobs.length===1 }
  const packet=hc(0,'packet',app,run)
  assert.equal(packet.id,id)
  assert.equal(packet.revision,revision)
  put(id+'/results.json',{loan,jobs})
  put(packet.trace,{revision,observations:Object.entries(result).map(([name,value])=>
    ({check:name,layer:'state',result:value,file:'results.json'}))})
  return {map,check,move}
}

function machine(move) {
  return () => {
    const loan=initial(),jobs=[]
    return action=>{
      if(action !== 'refresh') move(loan,action,{enqueue:desk=>jobs.push(desk)})
      return {desk:loan.desk_id,issuer:loan.issuing_id,jobs:[...jobs]}
    }
  }
}
try {
  mkdirSync(app)
  edit(broken)
  writeFileSync(join(app,'routes.mjs'),"export {move} from './transfer.mjs'\n")
  writeFileSync(join(app,'receipts.sql'),'SELECT issuing_id, COUNT(*) FROM loans GROUP BY issuing_id\n')
  writeFileSync(join(app,'queue.mjs'),'export function pending(loan) { return loan.active && loan.desk_id }\n')
  const start=hc(0,'start',app,run,file,'routes.mjs','receipts.sql','queue.mjs')
  put('plan.json',{objective,budget:3,goals:[notify],guards:[original,label],
    proof:Object.fromEntries(Object.keys(correct).map(k=>[k,'state']))})
  const base=await observe('0',start.revision)
  assert.equal(hc(0,'run','record',run,'0','-',start.revision).decision,'baseline')
  const discover={id:'observe',kind:'discover',accept:tr('Confirm the wrong destination with a real queued job','تأكيد وجهة التذكير من المهمة الفعلية'),
    trace:{id:'0',revision:start.revision,expect:{[notify]:false,[original]:true}}}
  const change={id:'transfer',kind:'implement',after:['observe'],writes:[file],
    accept:tr('Change only the reminder destination','تعديل وجهة التذكير مع الحفاظ على بيانات الإيصال')}
  const verify={id:'replay',kind:'verify',after:['transfer'],accept:tr('Replay the transfer and compare the receipt','إعادة النقل ومقارنة الإيصال والمهام')}
  const saveTasks=()=>put('tasks.json',{tasks:[discover,change,verify]})
  saveTasks()
  hc(0,'ready',app,run,'transfer')
  edit(regression)
  const first=hc(0,'diff',app,run)
  const bad=await observe('1',first.revision)
  const loss=hc(1,'run','record',run,'1','0',first.revision)
  assert.deepEqual(loss.failedGuards,[original])
  assert.equal(readFileSync(join(app,file),'utf8'),regression)
  edit(broken)
  assert.equal(hc(0,'diff',app,run).revision,start.revision)
  const restored=await loadMove('restore')
  const loan=initial(),out=[]
  restored(loan,'east',{enqueue:desk=>out.push(desk)})
  assert.deepEqual([loan.issuing_id,out],['west',['west']])
  change.basis=hc(0,'ready',app,run,'transfer').basis
  edit(fixed)
  const second=hc(0,'diff',app,run)
  const good=await observe('2',second.revision)
  const lab=await runLab({
    actions:['west','east','refresh'],seed:73,runs:36,steps:10,examples:[['east','refresh','west']],
    baseline:machine((item,next,q)=>{if(item.desk_id!==next){item.desk_id=next;q.enqueue(next)}}),
    candidate:machine(good.move),mutants:{'original-destination':machine(base.move),'rewritten-receipt':machine(bad.move)},
    properties:{'receipt-stable':({after})=>after.issuer==='west'}
  })
  assert.equal(lab.decision,'pass')
  assert.equal(lab.mutations.killed,2)
  put('2/lab.json',lab)
  assert.equal(hc(0,'run','record',run,'2','0',second.revision).decision,'keep')
  change.trace={id:'2',revision:second.revision,expect:{[notify]:true}}
  saveTasks()
  verify.basis=plan(run).tasks.find(t=>t.id==='replay').basis
  verify.trace={id:'2',revision:second.revision,expect:correct}
  saveTasks()
  const report=hc(0,'report',app,run)
  const history=hc(0,'history',run)
  history.rounds[1].recovery=tr('Restored the initial source and replayed both checks','استُعيد الكود الأصلي وتكررت التجربة للتحقق')
  put('graph.json',good.map)
  put('runtime.json',good.check)
  put('lab.json',lab)
  put('coordination.json',{objective,parallelism:2,minutesPerTask:10,contextPerTask:900})
  const store=join(dir,'knowledge')
  mkdirSync(join(store,'evidence'),{recursive:true})
  writeFileSync(join(store,'evidence/result.json'),readFileSync(join(run,'2/results.json')))
  writeFileSync(join(store,'notes.json'),JSON.stringify({notes:[{
    id:'receipt',kind:'decision',sources:[file,'receipts.sql'],evidence:['evidence/result.json'],
    summary:tr('The receipt stays with the original desk','الإيصال يظل مرتبطًا بالفرع الأصلي')
  }]}))
  memory('save',app,store,'study')
  const study={graph:good.map,runtime:good.check,report,lab,history,team:team(run),board:plan(run),
    adapt:adapt(app,run),rules:rules(run),memory:memory('recall',app,store,'study'),benchmark:await benchmark()}
  assert.equal(study.benchmark.decision,'pass')
  assert.equal(report.decision,'complete')
  assert.equal(study.adapt.decision,'aligned')
  if (process.argv.includes('--json')) console.log(JSON.stringify(study,null,2))
  else console.log(htmlDashboard(study,arabic))
} finally {
  rmSync(dir,{recursive:true,force:true})
}
