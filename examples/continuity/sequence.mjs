// Offline example. The reference proposes tests. An independent expectation still decides correctness.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { infer } from '../../skills/proofclimb/scripts/infer.mjs'
import { generate } from '../../skills/proofclimb/scripts/continuity.mjs'
import { desks } from './desks.mjs'

const root = fileURLToPath(new URL('.',import.meta.url))
const policy = JSON.parse(readFileSync(new URL('transfer.json',import.meta.url)))
const result = infer(root,policy,{
  adapter:desks('new'), keep:{maxPaths:320,maxActions:3200},
  search:{
    depth:12,budget:512,
    enabled:({state,action})=>action==='move' || action==='stamp' ||
      (action==='settle' && state.credit[state.desk==='west' ? 0 : 1]>0),
    target:({after,action})=>action==='settle' && after.credit.every(n=>n>=2) && after.payout>=2
  }
})
const plan = generate(result.policy)
const path = plan.paths.find(p=>p.id===result.target?.id)
console.log(JSON.stringify({decision:result.decision,reason:result.reason,kept:result.carriedPaths,
  paths:plan.paths.length,search:result.search,example:path?.steps.slice(0,result.target.step)},null,2))
if (result.decision!=='proposed' || !path) process.exitCode=2
