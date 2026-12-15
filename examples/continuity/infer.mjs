import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { infer } from '../../skills/proofclimb/scripts/infer.mjs'
import { generate } from '../../skills/proofclimb/scripts/continuity.mjs'
import { checkRules } from '../../skills/proofclimb/scripts/transitions.mjs'
import { desks } from './desks.mjs'

const root = fileURLToPath(new URL('.',import.meta.url))
const policy = JSON.parse(readFileSync(new URL('transfer.json',import.meta.url)))
const report = infer(root,policy,{adapter:desks('new'),keep:{maxPaths:320,maxActions:3200}})
const {pilot,policy:extended} = report
const plan = generate(extended)
// Simulated builds in a single process. Retain the pin separately in a real review.
const pin = pilot.rulePin
console.log(JSON.stringify({
  decision:report.decision,
  rules:pilot.rules.length,
  workflows:pilot.cycles,
  carried:report.carriedPaths,
  paths:plan.paths.length,
  selected:report.selected,
  unselected:report.unselected,
  control:checkRules(pilot,pin,desks('new')),
  alternative:checkRules(pilot,pin,desks('misassigned'))
},null,2))
