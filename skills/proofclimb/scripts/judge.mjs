// Evaluate a repeated observation against separately sourced policy.
import { isDeepStrictEqual as equal } from 'node:util'
import { lstatSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { canonical } from './reconciliation.mjs'
import { digest, need } from './progress.mjs'

const label=s=>typeof s==='string' && s.length>0 && s.length<=1024 && s===s.trim()
function shape(obj,names) {
  need(obj && typeof obj==='object' && !Array.isArray(obj) &&
    equal(Object.keys(obj).sort(),names.sort()),'Unexpected evidence fields')
}

function assess(input) {
  shape(input,['id','observations','rules'])
  const {id,observations:o,rules}=input
  shape(o,['left','right','repeatLeft','repeatRight','control','scope','revision','origin'])
  need([id,o.scope,o.revision,o.origin].every(label) && typeof o.control==='boolean' &&
    Array.isArray(rules) && rules.length<=128,'Check case identity, control and rule count')
  const accepted=[],ignored=[],seen=new Set()
  for(const rule of rules) {
    shape(rule,['id','scope','revision','origin','authority','source','relation',
      ...(rule.relation==='expected'?['expected']:[])])
    need([rule.id,rule.scope,rule.revision,rule.source,rule.origin].every(label) &&
      ['approved','documented','implementation','learned'].includes(rule.authority) &&
      ['equal','different','expected'].includes(rule.relation) &&
      !seen.has(rule.id),'Invalid or duplicate rule')
    seen.add(rule.id)
    const reason=rule.scope!==o.scope?'scope':rule.revision!==o.revision?'revision':
      rule.origin===o.origin?'same-origin':
      !['approved','documented'].includes(rule.authority)?'hypothesis':null
    if(reason)ignored.push({id:rule.id,reason})
    else accepted.push(rule)
  }
  const done=(status,reason)=>({id,status,reason,applied:accepted.map(x=>x.id),ignored,pin:digest(input)})
  if(!o.control)return done('review','control')
  if(!equal(o.left,o.repeatLeft) || !equal(o.right,o.repeatRight))return done('review','unstable')
  if(!accepted.length)return done('review','no-independent-rule')
  const strong=accepted.filter(r=>r.relation!=='different')
  if(!strong.length)return done('review','unspecified-difference')
  const values=strong.map(r=>r.relation==='equal'?o.left:r.expected)
  if(values.some(v=>!equal(v,values[0])) ||
    accepted.some(r=>r.relation==='different') && equal(values[0],o.left))
    return done('review','policy-conflict')
  if(!equal(o.right,values[0]))return done('regression','contract-mismatch')
  return equal(o.left,o.right)?done('supported','agreement'):done('intended','explicit-result')
}

export function judge(records) {
  const rows=canonical(records)
  need(Array.isArray(rows) && rows.length && rows.length<=1024 &&
    Buffer.byteLength(JSON.stringify(rows))<=8388608,'Supply 1–1024 cases up to 8 MiB')
  const cases=rows.map(assess)
  need(new Set(cases.map(x=>x.id)).size===cases.length,'Duplicate case ID')
  const counts=Object.fromEntries(['review','supported','regression','intended'].map(s=>
    [s,cases.filter(c=>c.status===s).length]))
  return {decision:counts.regression?'mismatch':counts.review?'review':'consistent',
    cases,counts,pin:digest(rows)}
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try {
    const file=process.argv[2]
    need(process.argv.length===3 && lstatSync(file).isFile() && lstatSync(file).size<=8388608,
      'Supply judge FILE.json')
    const result=judge(JSON.parse(readFileSync(file,'utf8')))
    console.log(JSON.stringify(result))
    process.exitCode=result.decision==='mismatch'?1:result.decision==='review'?2:0
  } catch {
    console.log(JSON.stringify({decision:'review',error:'Check evidence file, IDs and rule fields'}))
    process.exitCode=2
  }
}
