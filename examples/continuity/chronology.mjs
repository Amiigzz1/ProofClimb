import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { infer } from '../../skills/proofclimb/scripts/infer.mjs'
import { chronologyPlan } from '../../skills/proofclimb/scripts/chronology.mjs'
import { checkWorkflows } from '../../skills/proofclimb/scripts/stateful.mjs'
import { auditHistory, linkEvents } from '../../skills/proofclimb/scripts/history-audit.mjs'
import { inferPriority } from '../../skills/proofclimb/scripts/priority.mjs'
import { desks } from './desks.mjs'

const stream='batch'
const events=[4,3,-2].map((amount,i)=>({stream,amount,id:'part-'+i,version:i+1}))
const snapshots=[{stream,version:1,state:4},{stream,version:2,state:6}]
const history=auditHistory(events,{initial:()=>0,apply:(sum,e)=>sum+e.amount},snapshots)
const priority=inferPriority([[{due:3,n:1},{due:3,n:3},{due:5,n:2}]],['n','due'])
const linked=linkEvents([
  {key:'a',sequence:1,time:1,action:'request'},
  {key:'b',sequence:2,time:3,action:'request'},
  {key:'a',sequence:3,time:6,action:'complete'}
],{open:'request',close:'complete',within:5})

const policy=JSON.parse(readFileSync(new URL('transfer.json',import.meta.url)))
policy.explore.motifs=[{id:'shift',setup:['stamp'],cycle:['move','stamp'],reset:['resume'],
  handoff:['move'],undo:['pause'],delays:['pause'],readers:['west','east'],finish:['settle']}]
const reference=desks('new')
const report=infer(fileURLToPath(new URL('.',import.meta.url)),policy,{
  adapter:reference,keep:{maxPaths:280,maxActions:3200},guided:{limit:12,budget:256}
})
const plan=chronologyPlan(report,reference,{climb:{seed:7,width:8,rounds:2}})
const result=checkWorkflows(plan,plan.pin,{
  legacy:desks('old'),reference,variants:{healthy:desks('new'),shifted:desks('misassigned')}
},{memo:true})
console.log(JSON.stringify({history,priority,linked,coverage:plan.chronology,result},null,2))
