// Offline synthetic example. Keep declarations independent of the candidate under test.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { infer } from '../../skills/proofclimb/scripts/infer.mjs'
import { generate } from '../../skills/proofclimb/scripts/continuity.mjs'
import { checkTimeline } from '../../skills/proofclimb/scripts/timeline.mjs'
import { desks } from './desks.mjs'

const root = fileURLToPath(new URL('.',import.meta.url))
const policy = JSON.parse(readFileSync(new URL('transfer.json',import.meta.url)))
const goal = {id:'paid',test:({after,action})=>action==='settle' && after.payout>0}
const traces = [['stamp','settle','stamp','settle'],['stamp','move','stamp','settle']]
const report = infer(root,policy,{adapter:desks('new'),keep:{maxPaths:280,maxActions:2400},
  temporal:{depth:12,budget:512,traces,goals:[goal]}})
if (report.decision!=='proposed') throw Error(report.reason)
const [{selected,step}] = report.milestones
const path = generate(report.policy).paths.find(p=>p.id===selected)
const rule = {id:'credit-kept',kind:'always',test:row=>row.correct}
function replay(build) {
  const app = desks(build)
  let state = app.initial()
  const owed = {west:0,east:0}
  const rows = [{correct:true}]
  for (const token of path.steps.slice(0,step)) {
    if (token==='stamp' && !state.paused) owed[state.desk]++
    state = app.step(state,token).state
    rows.push({correct:state.credit[0]===owed.west && state.credit[1]===owed.east})
  }
  return checkTimeline(rows,[rule],{closed:true}).decision
}
const response = {id:'paid',kind:'response',when:r=>r.stamp,test:r=>r.paid,key:r=>r.desk,within:2}
const history = [{desk:'west',stamp:true,paid:false},{desk:'east',stamp:false,paid:true}]
const status = rows=>checkTimeline(rows,[response]).decision
const result = {kept:report.carriedPaths,selected,step,reference:replay('new'),
  pending:status(history),correct:status([...history,{desk:'west',stamp:false,paid:true}]),
  wrongDesk:status([...history,history[1]])}
console.log(JSON.stringify(result,null,2))
if (result.kept!==160 || result.reference!=='satisfied' || result.pending!=='review' ||
  result.correct!=='satisfied' || result.wrongDesk!=='violated') process.exitCode = 2
