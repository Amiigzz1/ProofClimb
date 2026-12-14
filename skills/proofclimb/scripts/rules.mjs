#!/usr/bin/env node
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { team } from './team.mjs'
import { read } from './plan.mjs'

function load(dir,name) {
  return JSON.parse(read(dir,name).toString('utf8').replace(/^\uFEFF/,''))
}

// Rank possible decision locations using a symptom's fields. A tie stays visible.
export function candidates(map,fields=[]) {
  const normalize = s=>s.replaceAll('_','').toLowerCase()
  const input = [...new Set(fields.map(normalize))]
  return map.rules.map(rule=>{
    const refs = rule.fields.map(normalize)
    const score = input.filter(term=>refs.some(name=>term===name || name.endsWith('.'+term))).length
    return {...rule,score}
  }).filter(r=>!input.length || r.score).sort((a,b)=>b.score-a.score || a.location.localeCompare(b.location,'en'))
}

export function rules(dir,fields=[]) {
  const map = load(dir,'graph.json')
  const review = team(dir)
  const data = new Map(review.rules.map(x=>[x.claim,x.observations]))
  const policy = lstatSync(join(dir,'policy.json'),{throwIfNoEntry:false}) ? load(dir,'policy.json') : {}
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) throw new Error('Expected a rule ID to policy mapping')
  const unlocated = Object.keys(policy).filter(id=>!map.rules.some(r=>r.id===id))
  const entries = candidates(map,fields).map(r=>{
    const rows = data.get(r.id) ?? []
    const decision = review.resolved.find(x=>x.claim===r.id)
    const conflict = review.conflicts.some(x=>x.claim===r.id)
    const statuses = [...new Set(rows.map(x=>x.status))]
    const open = review.open.some(x=>x.claim===r.id)
    const observed = open || conflict ? null : decision ? decision.value : rows[0]?.value ?? null
    const status = conflict ? 'conflict' : open ? 'hypothesis' : decision ? 'resolved' : !rows.length ? 'candidate' :
      rows.some(x=>x.value===null || ['unknown','hypothesis'].includes(x.status)) ? 'hypothesis' :
        statuses.includes('exception') ? 'exception' : statuses.includes('historical') ? 'historical' :
          statuses.includes('conditional') ? 'conditional' : 'confirmed'
    const intended = Object.hasOwn(policy,r.id) ? policy[r.id] : undefined
    if (intended !== undefined && !['string','boolean','number'].includes(typeof intended))
      throw new Error('Use an explicit scalar outcome for '+r.id)
    const comparison = intended === undefined ? 'unspecified' :
      ['candidate','hypothesis','conflict'].includes(status) ? 'unverified' :
        intended === observed ? 'matches' : 'different'
    return {...r,status,observed,intended,comparison,evidence:rows.flatMap(x=>x.evidence)}
  })
  const unsettled = entries.filter(x=>['unverified','different'].includes(x.comparison) || x.status==='conflict')
  return {decision:(review.required && review.decision!=='reviewed') || unsettled.length || unlocated.length || !entries.length || entries.some(x=>['candidate','hypothesis'].includes(x.status)) ?
    'pending' : 'classified', rules:entries, revision:map.revision, unlocated,
    note:'Scores count matching field names. Inspect the deciding branch and test it. A difference from intended policy requires a decision.'}
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [dir,...fields]=process.argv.slice(2)
    if (!dir) throw new Error('Usage: rules RUN [FIELD...]')
    const result=rules(dir,fields)
    console.log(JSON.stringify(result,null,2))
    if (result.decision==='pending') process.exitCode=2
  } catch(error) {
    console.log(JSON.stringify({decision:'pending',reason:error.message}))
    process.exitCode=2
  }
}
