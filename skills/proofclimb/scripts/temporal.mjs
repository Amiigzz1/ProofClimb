// Generate candidates on a trusted, disposable model only. Evidence comes from independent replay.
import { digest, need } from './progress.mjs'
import { label, shape } from './witness.mjs'
import { checked, ordered, transition } from './transitions.mjs'
import { minePatterns } from './patterns.mjs'

const bounded = (n,lo,hi)=>Number.isSafeInteger(n) && n>=lo && n<=hi
const same = (a,b)=>JSON.stringify(a)===JSON.stringify(b)

export function temporalLimits(options,app,actions) {
  need(app && options && typeof options==='object' && !Array.isArray(options) &&
    Object.keys(options).every(k=>['budget','depth','goals','traces'].includes(k)) &&
    bounded(options.depth,2,32) && bounded(options.budget,1,8192),
    'Supply a trusted model, temporal depth 2 to 32 and budget 1 to 8192')
  const {goals=[],traces=[]} = options
  need(Array.isArray(goals) && goals.length<=16 && Array.isArray(traces) && traces.length<=128,
    'Use up to 16 goals and 128 reviewed synthetic traces')
  const vocab = new Set(actions)
  for (const row of traces) need(Array.isArray(row) && bounded(row.length,1,64) &&
    [...row].every(t=>vocab.has(t)),'Use 1 to 64 declared actions per synthetic trace')
  const ids = new Set()
  for (const g of goals) {
    shape(g,['id','test'],'temporal goal')
    need(label(g.id) && !ids.has(g.id) && typeof g.test==='function','Supply distinct goals with synchronous tests')
    ids.add(g.id)
  }
}

// Revisit an observed interaction from different starting positions and across progress boundaries.
// Adjacent segments never cross a trace boundary. Repetition is a hypothesis, not an expectation.
function* variations(policy,pilot,patterns,depth) {
  const joint = k=>policy.checks[k]==='joint'
  const ticks = [...pilot.clocks].sort((a,b)=>a.amount-b.amount).map(c=>c.action)
  const tick = ticks.slice(0,1)
  const readers = pilot.readers.slice(0,2)
  const active = xs=>xs.filter(t=>!readers.includes(t))
  const {facts,toggles,cycles} = pilot
  const reversals = facts.filter(f=>f.enabledAfter?.length && f.unchangedAfter &&
    f.changes.some(k=>policy.checks[k]==='exception')).map(f=>f.action)
  const other = facts.filter(f=>f.enabledAfter?.length===0 && f.unchangedAfter===null &&
    !ticks.includes(f.action) && !toggles.includes(f.action)).map(f=>f.action)
  const checkpoints = [
    ...pilot.rules.filter(r=>r.changes.some(joint)).map(r=>r.after.concat(r.action)),
    ...pilot.checkpoints.filter(c=>c.impacts.some(joint)).map(c=>active(c.prefix).concat(c.action))
  ].filter((p,i,a)=>p.length>=2 && p.length<=depth && a.findIndex(x=>same(x,p))===i).slice(0,8)
  const pauses = cycles.filter(c=>c.reset.length && c.setup.length>1)
  for (const base of checkpoints) {
    const last = base.at(-1)
    const switchAt = base.findIndex(t=>toggles.includes(t))
    if (switchAt>0 && tick.length)
      yield ['offset',base.slice(0,switchAt).concat(tick,base.slice(switchAt))]
    for (const pause of pauses.slice(0,2))
      yield ['interrupt',base.concat(pause.reset,tick,last,readers)]
    for (const middle of [tick,...toggles.slice(0,2).map(t=>[t,...tick])]) {
      if (!middle.length) continue
      const cycle = middle.concat(base)
      const copies = Math.min(6,Math.floor((depth-base.length)/cycle.length))
      if (copies<1) continue
      const repeated = n=>base.concat(Array(n).fill(cycle).flat())
      yield ['accumulate',repeated(copies),cycle.length]
      for (const undo of reversals.slice(0,2)) {
        for (const between of [...toggles,...other].slice(0,5)) {
          const suffix = [between,undo]
          const n = Math.min(copies,Math.floor((depth-base.length-suffix.length)/cycle.length))
          for (const count of new Set([n,Math.max(1,n-1),1]))
            if (count>=1) yield ['reverse',repeated(count).concat(suffix)]
        }
      }
    }
  }
  // Swap equivalent writers, then test a partial cycle, a paused edit, and repeated completion.
  for (const pause of pauses.slice(0,4)) {
    const first = facts.find(f=>f.action===pause.setup[0])
    const substitutes = facts.filter(f=>f.enabledAfter?.length===0 && same(f.writes,first.writes))
    const edits = cycles.filter(c=>!c.reset.length && c.setup.length>1 && c.setup[0]===first.action)
    for (const edit of edits.slice(0,3)) {
      yield ['paused-edit',pause.setup.concat(tick,pause.reset,edit.action,readers)]
      if (ticks.length) for (const peer of substitutes.slice(0,6))
        yield ['repeat-finish',[peer.action,edit.action,...pause.setup.slice(1),ticks.at(-1),ticks.at(-1),...readers]]
    }
  }
  for (const {steps,support,repeats} of patterns) {
    if (steps.length>depth) continue
    yield ['segment',steps]
    if (support>1 || repeats>1) {
      const count = Math.min(repeats+1,Math.floor(depth/steps.length))
      if (count>1) yield ['recur',Array(count).fill(steps).flat()]
    }
  }
}

// Compare like-for-like endings of successive cycles. A later pass may set a new flag
// or update more counters than earlier passes even when the same action succeeds.
function footprint(before,after,writes) {
  let gains = 0, flags = 0
  const pairs = writes.map(k=>[before[k],after[k]])
  while (pairs.length) {
    const [a,b] = pairs.pop()
    if (b===true && a!==true) flags++
    if (Number.isFinite(a) && Number.isFinite(b) && b>a) gains++
    if (b && typeof b==='object') for (const [k,x] of Object.entries(b))
      pairs.push([a && typeof a==='object' && Object.hasOwn(a,k) ? a[k] : undefined,x])
  }
  return {gains,flags}
}

function discover(policy,pilot,app,{depth,budget,goals=[],traces=[]}) {
  const {actions} = policy.explore
  const histories = policy.histories.map(h=>h.prefix.concat(h.steps))
  const patterns = minePatterns(traces.concat(histories),{limit:48})
  const fields = Object.keys(policy.checks)
  const trace = [], hits = [], goalsFound = new Map(), buckets = new Map(), examples = new Set()
  let transitions = 0, duplicates = 0, deepest = 0
  const initial = checked(app.initial())
  const root = {state:initial,path:[]}
  trace.push(digest(ordered(initial)))
  const record = (rule,path,changes)=>{
    if (!path.length || path.length>depth) return
    const full = path.length===1 ? [...path,actions[0]] : path
    if (examples.has(digest(full))) return
    examples.add(digest(full))
    const cut = Math.ceil(full.length/2)
    if (!buckets.has(rule)) buckets.set(rule,[])
    buckets.get(rule).push({rule,prefix:full.slice(0,cut),steps:full.slice(cut),fields:changes})
  }
  function step(parent,action) {
    transitions++
    const path = parent.path.concat(action)
    deepest = Math.max(deepest,path.length)
    const {next,changes,diff,observations} = transition(app,parent.state,action,fields)
    const fingerprint = digest(ordered(next.state))
    const matched = []
    // Transition predicates must run even when the destination is already known.
    for (const {id,test} of goals) {
      const yes = test(structuredClone({before:parent.state,after:next.state,action,effect:next.effect}))
      need(typeof yes==='boolean','Temporal goal predicates must return booleans')
      if (yes) {
        matched.push(id)
        if (!goalsFound.has(id) || goalsFound.get(id).length>path.length) goalsFound.set(id,path)
      }
    }
    if (matched.length) hits.push([digest(path),matched])
    trace.push(digest([path,fingerprint,ordered(next.effect),observations,matched]))
    return {state:next.state,path,changes,diff,fingerprint}
  }
  // Preserve full state (including a journal). Bound the frontier independently of the action budget.
  const queue = [root], seen = new Set([digest(ordered(initial))]), effects = new Set()
  const breadth = goals.length ? Math.ceil(budget/2) : Math.floor(budget/4)
  let capped = false
  for (const node of queue) {
    if (transitions>=breadth) break
    if (node.path.length===depth) continue
    for (const action of actions) {
      if (transitions>=breadth) break
      const child = step(node,action)
      const signature = digest([action,child.changes,child.diff.writes,child.diff.shrinks])
      if (!effects.has(signature) && child.path.length>=2 && child.diff.writes.length) {
        effects.add(signature)
        record('transition',child.path,child.changes)
      }
      if (seen.has(child.fingerprint)) { duplicates++; continue }
      if (queue.length===256) { capped=true; continue }
      seen.add(child.fingerprint)
      queue.push(child)
    }
  }
  const breadthTransitions = transitions
  const walked = new Set()
  const edits = pilot.facts.filter(f=>f.enabledAfter?.length===0 && !f.unchangedAfter &&
    !pilot.clocks.some(c=>c.action===f.action) && !pilot.toggles.includes(f.action))
    .sort((a,b)=>a.writes.length-b.writes.length).slice(0,3)
  const reversals = pilot.facts.filter(f=>f.enabledAfter?.length && f.unchangedAfter &&
    f.changes.some(k=>policy.checks[k]==='exception')).slice(0,2)
  for (const [rule,path,period] of variations(policy,pilot,patterns,depth)) {
    if (transitions>=budget) break
    if (path.length<2 || path.length>depth || transitions+path.length>budget) continue
    const hash = digest(path)
    if (walked.has(hash)) continue
    walked.add(hash)
    let node = root
    const changed = new Set()
    let joint = 0, previous
    for (const token of path) {
      const parent = node
      node = step(node,token)
      if (period && (path.length-node.path.length)%period===0) {
        const now = footprint(parent.state,node.state,node.diff.writes)
        if (previous && (now.flags>previous.flags || now.gains>previous.gains) &&
            node.path.length+2<=depth) {
          for (const edit of edits) for (const undo of reversals) {
            if (transitions+2+path.length-node.path.length>budget) continue
            const middle = step(node,edit.action)
            const end = step(middle,undo.action)
            if (middle.diff.writes.length && end.diff.writes.length)
              record('boundary-undo',end.path,end.changes)
          }
        }
        previous = now
      }
      for (const k of node.changes) changed.add(k)
      if (node.changes.some(k=>policy.checks[k]==='joint')) joint++
    }
    // Prefer repeated interactions to long traces that cease making progress.
    if (['accumulate','reverse'].includes(rule) && joint<2) continue
    record(rule,path,[...changed])
  }
  const tests = []
  for (const path of goalsFound.values()) {
    const full = path.length===1 ? [...path,actions[0]] : path
    tests.push({rule:'milestone',prefix:full.slice(0,1),steps:full.slice(1),fields:[]})
  }
  const order = ['offset','interrupt','accumulate','reverse','boundary-undo','paused-edit','repeat-finish','recur','segment','transition']
  for (let index=0;index<32;index++) for (const rule of order) {
    const item = buckets.get(rule)?.[index]
    if (item && tests.length<96) tests.push(item)
  }
  const targets = goals.map(({id})=>({id,path:goalsFound.get(id) ?? null}))
  return {depth,budget,transitions,deepest,breadthTransitions,states:seen.size,duplicates,frontierCapped:capped,
    exhausted:transitions===budget,patterns,targets,hits,trace:digest(trace),tests}
}

export function temporal(policy,pilot,app,options) {
  temporalLimits(options,app,policy.explore.actions)
  const first = discover(policy,pilot,app,options)
  need(digest(first)===digest(discover(policy,pilot,app,options)),'Unstable temporal exploration')
  return {...first,executions:2}
}
