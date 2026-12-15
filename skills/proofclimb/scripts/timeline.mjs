// Check ordered observations from one synthetic path. Opening is index zero.
import { need } from './progress.mjs'
import { checked } from './transitions.mjs'
import { label } from './witness.mjs'

const record = x=>x && typeof x==='object' && Object.getPrototypeOf(x)===Object.prototype
const valid = x=>Number.isSafeInteger(x) && x>=1 && x<=4096
const response = kind=>kind==='response' || kind==='next'

function validate(rule,ids) {
  need(record(rule) && label(rule.id) && !ids.has(rule.id),'Use a distinct label for each timeline rule')
  ids.add(rule.id)
  const {kind,within} = rule
  need(['always','eventually','until','response','next'].includes(kind),'Unknown timeline rule')
  const required = ['test']
  if (kind==='until') required.push('hold')
  if (response(kind)) required.push('when')
  if (response(kind) && Object.hasOwn(rule,'key')) required.push('key')
  const fields = ['id','kind',...required]
  if (kind!=='always' && Object.hasOwn(rule,'within')) {
    need(valid(within) && (kind!=='next' || within===1),'Invalid timeline deadline')
    fields.push('within')
  }
  need(Reflect.ownKeys(rule).length===fields.length && fields.every(k=>Object.hasOwn(rule,k)) &&
    required.every(k=>typeof rule[k]==='function'),'Missing or unexpected timeline rule field')
}

function call(fn,row,key=false) {
  const run = ()=>fn(structuredClone(row))
  const value = run()
  need(key ? typeof value==='string' && value.length>0 && value.length<=128 : typeof value==='boolean',
    key ? 'Expected a nonempty timeline key up to 128 characters' : 'Expected a boolean timeline predicate')
  need(value===run(),'Unstable timeline callback')
  return value
}

function evaluate(rows,rule,closed) {
  const {id,kind,within,test,when,key,hold} = rule
  const last = rows.length-1
  const violations = [], pending = []
  let triggers = 1
  function unresolved(start,deadline) {
    if (closed || deadline<=last) violations.push({start,at:Math.min(last,deadline)})
    else pending.push(start)
  }
  if (response(kind)) {
    triggers = 0
    const span = kind==='next' ? 1 : within ?? rows.length
    // Looking backwards, the nearest later match discharges every applicable
    // trigger for that key. Register the current match only after its trigger.
    const nearest = new Map()
    for (let i=last;i>=0;i--) {
      const hit = call(test,rows[i]), start = call(when,rows[i])
      if (!hit && !start) continue
      const owner = key ? call(key,rows[i],true) : ''
      if (start) {
        triggers++
        if ((nearest.get(owner) ?? Infinity)>i+span) unresolved(i,i+span)
      }
      if (hit) nearest.set(owner,i)
    }
    violations.reverse()
    pending.reverse()
  } else if (kind==='always') {
    triggers = rows.length
    for (const [i,row] of rows.entries()) if (!call(test,row)) violations.push({start:i,at:i})
  } else {
    const deadline = within ?? rows.length
    for (let i=0;i<=Math.min(last,deadline);i++) {
      if (call(test,rows[i])) break
      if (kind==='until' && !call(hold,rows[i])) {
        violations.push({start:0,at:i})
        break
      }
      if (i===last || i===deadline) unresolved(0,deadline)
    }
  }
  const status = violations.length ? 'violated' : pending.length ? 'pending' :
    triggers ? 'satisfied' : 'unexercised'
  return {id,kind,status,triggers,violations,pending}
}

export function checkTimeline(rows,rules,options={}) {
  need(record(options) && Reflect.ownKeys(options).every(k=>k==='closed' && typeof options[k]==='boolean'),
    'Use a boolean closed option')
  need(Array.isArray(rows) && valid(rows.length),'Supply 1 to 4096 observations')
  need(Array.isArray(rules) && valid(rules.length) && rules.length<=64,'Supply 1 to 64 timeline rules')
  const ids = new Set()
  for (const rule of rules) validate(rule,ids)
  const observations = []
  let bytes = 0
  for (const row of rows) {
    const item = checked(row)
    bytes += Buffer.byteLength(JSON.stringify(item))
    need(bytes<=1024*1024,'Limit observations to 1 MiB')
    observations.push(item)
  }
  const results = rules.map(rule=>evaluate(observations,rule,options.closed===true))
  const decision = results.some(r=>r.status==='violated') ? 'violated' :
    results.every(r=>r.status==='satisfied') ? 'satisfied' : 'review'
  return {decision,results}
}
