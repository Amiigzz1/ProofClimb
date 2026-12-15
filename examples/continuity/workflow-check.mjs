// Offline example. Preserve the guided plan, extend it and check two models.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { infer } from '../../skills/proofclimb/scripts/infer.mjs'
import { workflowPlan } from '../../skills/proofclimb/scripts/process-plan.mjs'
import { checkWorkflows } from '../../skills/proofclimb/scripts/stateful.mjs'
import { climbWorkflows } from '../../skills/proofclimb/scripts/climb.mjs'
import { reconcile } from '../../skills/proofclimb/scripts/reconciliation.mjs'
import { desks } from './desks.mjs'

const root=fileURLToPath(new URL('.',import.meta.url))
const policy=JSON.parse(readFileSync(new URL('transfer.json',import.meta.url)))
const reference=desks('new')
const inference=infer(root,policy,{adapter:reference,keep:{maxPaths:280,maxActions:3200},
  guided:{limit:12,budget:256}})
const events=['stamp','move','settle','west','east'].map((action,sequence)=>({
  caseId:'workshop',sequence,action
}))
const plan=workflowPlan(inference,{reference,events})
const extended=climbWorkflows(plan,plan.pin,reference,{seed:47,rounds:3,width:12})
const result=checkWorkflows(extended,extended.pin,{
  legacy:desks('old'),reference,variants:{control:desks('new'),alternative:desks('misassigned')}
},{property:({row})=>row.credit>=0})
const before=[{id:1,units:3},{id:2,units:0}]
const after=[before[0],before[0]]
console.log(JSON.stringify({retained:plan.retained,selected:extended.paths.length,search:extended.search,
  result,balances:reconcile(before,after,{keys:['id'],unique:true})},null,2))
