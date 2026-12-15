// Run with node examples/continuity/relations.mjs from the distribution root.
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { infer } from '../../skills/proofclimb/scripts/infer.mjs'
import { traceOrigins } from '../../skills/proofclimb/scripts/origins.mjs'
import { mineProcess, replayProcess } from '../../skills/proofclimb/scripts/process.mjs'
import { checkPairs } from '../../skills/proofclimb/scripts/pairs.mjs'
import { desks } from './desks.mjs'

const records = [
  {id:'earned',activity:'stamp',actor:'west',direct:[],indirect:[]},
  {id:'owner',activity:'move',actor:'east',direct:[],indirect:[]},
  {id:'display',activity:'west',actor:'reader',direct:['earned'],indirect:['owner']}
]
const output = 'display', executions = ['one','two','three']
const events = records.map(({activity},i)=>({id:executions[i],action:activity,
  objects:[{type:'ticket',id:'t1'}]}))
const graph = mineProcess(events)
const order = replayProcess(events,[events[1],events[0],events[2]])
const origins = traceOrigins(records,output)
const policy = JSON.parse(readFileSync(new URL('transfer.json',import.meta.url)))
const root = fileURLToPath(new URL('.',import.meta.url))
const report = infer(root,policy,{adapter:desks('new'),keep:{maxPaths:280,maxActions:2400},
  relations:{records,output,executions,limit:16}})
if (report.decision!=='proposed') throw Error(report.reason)

// Both runs start from independent state. The contract concerns already earned
// credit at the original desk. A move may still change the active desk.
const pair = {id:'preserve',source:['stamp','west'],followup:['stamp','move','west']}
function verify(version) {
  return checkPairs([pair],actions=>{
    const model = desks(version)
    let state = model.initial()
    for (const action of actions) state = model.step(state,action).state
    return model.observe(state,actions.at(-1)).credit
  },(before,after)=>before===after)
}
console.log(JSON.stringify({edges:graph.edges.length,order:order.decision,roots:origins.roots,
  proposals:report.relations.proposed,pairedInPlan:report.relationCoverage.filter(c=>c.source && c.followup).length,
  executionOrder:report.relations.cases.find(c=>c.id.startsWith('revision-order')),
  independent:verify('new').decision,wrongDesk:verify('misassigned').decision,kept:report.carriedPaths},null,2))
