// Run from the distribution root. This uses a disposable two-desk model.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { infer } from '../../skills/proofclimb/scripts/infer.mjs'
import { generate } from '../../skills/proofclimb/scripts/continuity.mjs'
import { branchCases } from '../../skills/proofclimb/scripts/finite.mjs'
import { replaySchedule } from '../../skills/proofclimb/scripts/schedules.mjs'
import { desks } from './desks.mjs'

const root = fileURLToPath(new URL('.',import.meta.url))
const policy = JSON.parse(readFileSync(new URL('transfer.json',import.meta.url)))
const actors = {writer:['stamp','settle'],mover:['move','east']}
const before = [[['writer',0],['mover',0]]]
const result = infer(root,policy,{adapter:desks('new'),keep:{maxPaths:280,maxActions:2400},
  scenarios:{actors,before}})
if (result.decision!=='proposed') throw Error(result.reason)
const plan = generate(result.policy)
const orders = result.orders.filter(c=>c.selected)
function inspect(build) {
  const model = desks(build)
  let wrong=0
  for (const {selected,...order} of orders) {
    const path = plan.paths.find(p=>p.id===selected)
    const {steps} = replaySchedule(actors,order,{before})
    let s = model.initial()
    for (const [i,a] of steps.entries()) {
      if (path.steps[i]!==a) throw Error('Schedule changed')
      const {state,effect} = model.step(s,a)
      s = state
      // West earned the stamp before the move. East must see zero on its own reader.
      if (a==='east' && model.observe(state,effect).credit!==0) wrong++
    }
  }
  return wrong
}

const values = [0,1,2,3,4]
const report = branchCases({earned:values,paid:values},fork=>{
  const terms = {earned:1,paid:-1}
  if (fork({terms,op:'<',value:0})) return 'overpaid'
  return fork({terms,op:'=',value:0}) ? 'settled' : 'outstanding'
})
const summary = {kept:result.carriedPaths,checked:orders.length,good:inspect('new'),
  wrong:inspect('misassigned'),branches:report.cases.map(c=>c.result),complete:report.complete}
console.log(JSON.stringify(summary,null,2))
if (summary.kept!==160 || summary.checked!==3 || summary.good || summary.wrong!==3 ||
  !summary.complete || summary.branches.length!==3) process.exitCode=2
