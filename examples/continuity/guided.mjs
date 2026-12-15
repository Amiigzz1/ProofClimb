// Run from the distribution root with node examples/continuity/guided.mjs.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { infer } from '../../skills/proofclimb/scripts/infer.mjs'
import { checkModel } from '../../skills/proofclimb/scripts/model.mjs'
import { selectChecks } from '../../skills/proofclimb/scripts/selection.mjs'
import { desks } from './desks.mjs'

function inventory(wrong) {
  return checkModel({
    initial:()=>({free:3,held:0}),
    actions:['reserve','cancel'],
    step:(s,action)=>{
      if (action==='reserve' && s.free) { s.free--; s.held++ }
      if (action==='cancel' && s.held) { s.free+=wrong?2:1; s.held-- }
      return s
    },
    invariant:s=>s.free+s.held===3
  })
}

const checks = selectChecks([
  {id:'original',cost:1,covers:['open']},
  {id:'both',cost:3,covers:['hold','release']},
  {id:'reserve',cost:1,covers:['hold']},
  {id:'cancel',cost:1,covers:['release']}
],{required:['original'],exact:true})

const policy = JSON.parse(readFileSync(new URL('transfer.json',import.meta.url)))
policy.explore.motifs = [{id:'credit',setup:['open','stamp'],cycle:['move','settle'],
  reset:['move','stamp'],handoff:['move'],undo:['pause'],readers:['west','east'],delays:['pause'],finish:['settle']}]
const report = infer(fileURLToPath(new URL('.',import.meta.url)),policy,{
  adapter:desks('new'),keep:{maxPaths:280,maxActions:2400},
  guided:{limit:12,budget:256,features:({after})=>after.credit[0]>0 ? ['earned-west'] : []}
})
if (report.decision!=='proposed') throw Error(report.reason)
console.log(JSON.stringify({control:inventory(false),alternative:inventory(true),checks,
  retained:report.carriedPaths,guided:report.guided,coverage:report.guidedCoverage},null,2))
