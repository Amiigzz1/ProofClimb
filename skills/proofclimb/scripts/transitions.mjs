// Optional, trusted synchronous adapter. Never import project code from the CLI.
import { isDeepStrictEqual as equal } from 'node:util'
import { need, digest } from './progress.mjs'
import { label, shape } from './witness.mjs'

const record = x => x !== null && typeof x === 'object' && !Array.isArray(x)
export const ordered = value => Array.isArray(value) ? value.map(ordered) : record(value)
  ? Object.fromEntries(Object.keys(value).sort().map(k=>[k,ordered(value[k])])) : value
const unique = values => [...new Set(values)]
const safe = k => /^[a-z_][a-z0-9_]{0,63}$/i.test(k) && !/secret|password|credential|token|api_?key/i.test(k)
const size = x => Array.isArray(x) ? x.length : record(x)
  ? Object.values(x).reduce((n,v)=>n+(Array.isArray(v) ? v.length : 0),0) : 0

export function checked(value) {
  const text = JSON.stringify(value,(_key,x)=>{
    if (typeof x==='number' && Number.isInteger(x)) need(Number.isSafeInteger(x),'Use strings for large integers')
    return x
  })
  need(text && text.length<=65536 && equal(value,JSON.parse(text)),'Use small plain JSON transitions')
  return JSON.parse(text)
}

// A same-named alias or an empty array alone does not establish that a field is the journal.
function delta(app, state, next) {
  const before = checked(app.log(structuredClone(state)))
  const after = checked(app.log(structuredClone(next)))
  need(Array.isArray(before) && Array.isArray(after),'Provide an event array')
  const writes = [], grows = [], shrinks = [], numbers = []
  const fields = unique([...Object.keys(state),...Object.keys(next)]).sort()
  need(fields.length<=128 && fields.every(safe),'Project state to at most 128 simple, nonsensitive field names')
  for (const k of fields) {
    const a = state[k], b = next[k]
    if (equal(a,b) || (equal(a,before) && equal(b,after))) continue
    writes.push(k)
    if (size(b)>size(a)) grows.push(k)
    if (size(b)<size(a)) shrinks.push(k)
    if (Number.isSafeInteger(a) && Number.isSafeInteger(b) && b>a && b-a<=366) numbers.push([k,b-a])
  }
  return {writes,grows,shrinks,numbers}
}

export function transition(app,state,action,fields) {
  const view = (state,effect)=>{
    const value = checked(app.observe(structuredClone(state),structuredClone(effect)))
    shape(value,fields,'pilot observation')
    return value
  }
  const next = checked(app.step(structuredClone(state),action))
  shape(next,['state','effect'],'pilot transition')
  need(record(next.state),'Return a state object')
  const diff = delta(app,state,next.state)
  const a = view(state,null), b = view(next.state,next.effect)
  const changes = fields.filter(k=>!equal(a[k],b[k]))
  const observations = digest(ordered(fields.map(k=>[k,a[k],b[k]])))
  return {diff,changes,observations,next}
}

function sample(policy,app) {
  const {actions} = policy.explore
  const fields = Object.keys(policy.checks)
  const initial = checked(app.initial())
  need(record(initial),'Use an object as the state')
  const queue = [{state:initial,path:[]}]
  const visited = new Set(), rows = [], edges = new Map()
  const maxStates = Math.min(64,Math.floor(2048/actions.length))
  const rules = [], signatures = new Set(), extra = []
  let truncated = false, retries = 0
  for (const {state,path} of queue) {
    const outgoing = []
    edges.set(JSON.stringify(path),outgoing)
    for (const action of actions) {
      const {diff,changes,observations,next} = transition(app,state,action,fields)
      const row = {action,path,...diff,changes,observations,state:digest(ordered(next))}
      const signature = digest([action,diff,changes])
      if (!signatures.has(signature)) {
        signatures.add(signature)
        if (rules.length<256) rules.push({after:path,action,...diff,changes,observations})
      }
      rows.push(row)
      outgoing.push(row)
      if (!diff.writes.length) continue
      // Include two consecutive effects even if they alter the same fields.
      const key = digest([path.at(-1) ?? null, action, diff, changes])
      if (visited.has(key)) continue
      visited.add(key)
      if (queue.length>=maxStates || path.length>=4) { truncated = true; continue }
      queue.push({state:next.state,path:[...path,action]})
    }
  }
  const follow = path=>edges.get(JSON.stringify(path)) ?? []
  const root = follow([])
  const facts = [], readers = [], toggles = [], increments = [], cycles = []
  for (const first of root) {
    const {action} = first
    const items = rows.filter(r=>r.action===action)
    const start = items.find(r=>r.writes.length)
    if (!start && items.some(r=>r.changes.some(k=>policy.checks[k]!=='preserve'))) readers.push(action)
    const twice = follow([action]).find(r=>r.action===action)
    if (twice && first.writes.length===1 && equal(first.writes,twice.writes)) {
      if (first.numbers.length && equal(first.numbers,twice.numbers)) {
        const [[field,amount]] = first.numbers
        increments.push({action,field,amount})
      }
      const two = queue.find(x=>x.path.length===2 && x.path.every(t=>t===action))
      const field = first.writes[0]
      if (two && equal(initial[field],two.state[field])) toggles.push(action)
    }
    const sum = k=>unique(items.flatMap(r=>r[k]))
    facts.push({action,enabledAfter:start?.path ?? null,unchangedAfter:items.find(r=>!r.writes.length)?.path ?? null,
      writes:sum('writes'),grows:sum('grows'),shrinks:sum('shrinks'),changes:sum('changes')})
    if (!start) continue
    const setup = [...start.path,action]
    const stack = [{path:setup,reset:[]}]
    for (const {path,reset} of stack) {
      const again = follow(path).find(r=>r.action===action)
      if (!again) continue
      if (again.writes.length && (start.grows.length ? start.grows.some(k=>again.grows.includes(k))
        : start.writes.some(k=>again.writes.includes(k)))) {
        cycles.push({setup,reset,action})
        break
      }
      if (reset.length>=2) continue
      for (const item of follow(path)) {
        if (!item.writes.length || item.action===action || item.shrinks.some(k=>start.grows.includes(k))) continue
        stack.push({path:[...path,item.action],reset:[...reset,item.action]})
      }
    }
    // Breadth-first sampling can stop before a gated operation becomes repeatable.
    // Try the observed prerequisite after a state change and verify the second append.
    if (start.grows.length && !cycles.some(c=>c.action===action)) {
      const saved = queue.find(x=>equal(x.path,setup))
      if (!saved) continue
      for (const item of follow(setup)) {
        if (!item.writes.length || item.shrinks.some(k=>start.grows.includes(k))) continue
        const reset = [item.action,...start.path]
        if (retries+reset.length+1>512) { truncated = true; break }
        let state = saved.state, valid = true, diff
        for (const token of [...reset,action]) {
          retries++
          const trial = transition(app,state,token,fields)
          const {next} = trial
          extra.push(digest([token,ordered(trial)]))
          diff = trial.diff
          if (!diff.writes.length || diff.shrinks.some(k=>start.grows.includes(k))) { valid = false; break }
          state = next.state
        }
        if (valid && diff.grows.some(k=>start.grows.includes(k))) {
          cycles.push({setup,reset,action})
          break
        }
      }
    }
  }
  // An action that looks inert on a blank state may be decisive deep inside an accepted history.
  const checkpoints = []
  for (const h of policy.histories ?? []) {
    const sequence = [...h.prefix,...h.steps]
    let state = initial
    for (const [i,action] of sequence.entries()) {
      const trial = transition(app,state,action,fields)
      extra.push(digest([action,ordered(trial)]))
      state = trial.next.state
      if (!i || i>=32) continue
      const impacts = trial.changes.filter(k=>['joint','change'].includes(policy.checks[k]))
      if (impacts.length) checkpoints.push({prefix:sequence.slice(0,i),action,tail:sequence.slice(i+1,i+5),impacts})
    }
  }
  checkpoints.sort((a,b)=>Number(b.impacts.some(k=>policy.checks[k]==='joint'))-
    Number(a.impacts.some(k=>policy.checks[k]==='joint')))
  // A time-like counter is a hypothesis. Prefer fields with several independently observed strides.
  const strides = increments.filter(r=>increments.some(x=>x.field===r.field && x.amount!==r.amount))
  const clocks = strides.length ? strides : increments
  return {transitions:rows.length+extra.length,truncated,fields,rules,checkpoints,omittedRules:signatures.size-rules.length,facts,readers,toggles,clocks,cycles,trace:digest([rows,extra])}
}

export function discover(policy,app) {
  const first = sample(policy,app)
  need(equal(first,sample(policy,app)),'Unstable transition evidence')
  return {...first,executions:2,rulePin:digest([first.fields,first.rules])}
}

// Check learned examples against a second trusted implementation, using an independently kept pin.
// A deviation is a question about behavior. It may be an intended change.
export function checkRules(pilot,pin,app) {
  const {fields,rules} = pilot
  need(Array.isArray(fields) && fields.length>0 && fields.length<=48 && fields.every(label) &&
    new Set(fields).size===fields.length && Array.isArray(rules) && rules.length>0 && rules.length<=256 &&
    digest([fields,rules])===pin,'Review the original rule fingerprint and observations')
  const differences = []
  for (const rule of rules) {
    const {after,action} = rule
    need(Array.isArray(after) && after.length<=4 && after.every(label) && label(action),'Invalid rule sequence')
    let state = checked(app.initial())
    need(record(state),'Use an object as the state')
    for (const token of after) state = transition(app,state,token,fields).next.state
    const {diff,changes,observations} = transition(app,state,action,fields)
    const actual = {after,action,...diff,changes,observations}
    if (!equal(actual,rule)) differences.push({after,action,changed:Object.keys(actual).filter(k=>!equal(rule[k],actual[k]))})
  }
  return {decision:differences.length ? 'review' : 'reproduced',checked:rules.length,differences}
}
