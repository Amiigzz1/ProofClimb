// Explore only a caller-supplied synthetic reference. Never read candidate outcomes.
import { isDeepStrictEqual as equal } from 'node:util'
import { digest, need } from './progress.mjs'
import { checked, ordered, transition } from './transitions.mjs'

const between = (n,min,max)=>Number.isSafeInteger(n) && n>=min && n<=max
const key = (prefix,steps)=>JSON.stringify([prefix,steps])
const unit = (seed,path)=>parseInt(digest([seed,path]).slice(0,8),16)/4294967296

export function limits(request,adapter) {
  need(request && typeof request==='object' && !Array.isArray(request) &&
    Object.keys(request).every(k=>['depth','budget','enabled','target'].includes(k)),
    'Supply a search depth and budget, with optional enabled and target functions')
  const {depth,budget,enabled,target} = request
  need(adapter && between(depth,2,24) && between(budget,1,8192),
    'Use a trusted reference, depth 2 to 24 and a budget of 1 to 8192 transitions')
  for (const fn of [enabled,target]) need(fn===undefined || typeof fn==='function','Expected synchronous predicates')
}

function predicate(fn,value) {
  const result = fn(structuredClone(value))
  need(typeof result==='boolean','Each search predicate must return a boolean')
  return result
}

// Generate alternatives at an observed business boundary. Preserve setup, vary an earlier
// command, then continue towards the same outcome even when the extra step had no effect.
function* variations(policy,readers,seed,depth) {
  const {actions} = policy.explore
  const lists = policy.histories.map(h=>[...h.prefix,...h.steps].filter(t=>!readers.includes(t)))
  const operations = actions.filter(t=>!readers.includes(t))
  if (!operations.length) return
  const max = Math.max(...lists.map(a=>a.length))
  for (let j=0;j<operations.length;j++) for (let i=0;i<max;i++) {
    for (const [index,path] of lists.entries()) {
      if (i>=path.length || path.length<2 || path.length>depth) continue
      const at = path.length-1-i
      const pos = Math.floor(unit(seed,[index,i])*operations.length)
      const token = operations[(pos+j)%operations.length]
      const head = path.slice(0,at)
      const rest = path.slice(at)
      if (path.length<depth) yield [...head,token,...rest]
      if (token!==rest[0]) yield [...head,token,...rest.slice(1)]
    }
  }
}

function search(policy,pilot,app,{depth,budget,enabled,target}) {
  const {actions,seed} = policy.explore
  const fields = Object.keys(policy.checks)
  const visits = new Map(), branches = new Set(), trace = [], candidates = new Map()
  const disabled = new Set(), progressed = new Set(), goals = new Set()
  let spent = 0, deepest = 0, blocked = 0, unchanged = 0, transitions = 0
  const initial = checked(app.initial())
  need(initial!==null && typeof initial==='object' && !Array.isArray(initial),'Expected an initial state object')
  trace.push(digest(ordered(initial)))
  const values = Object.values(initial)
  const journalOnly = values.length===1 && Array.isArray(values[0]) &&
    equal(values[0],checked(app.log(structuredClone(initial))))
  const readers = journalOnly ? [] : pilot.readers.slice(0,2)
  const weights = {preserve:0,exception:1,change:2,joint:4}

  function inspect(state,path,action) {
    if (spent===budget) return
    spent++
    if (enabled && !predicate(enabled,{state,path,action})) {
      blocked++
      disabled.add(action)
      trace.push(digest([path,action,false]))
      return
    }
    const {diff,next,changes,observations} = transition(app,state,action,fields)
    transitions++
    const hit = target && predicate(target,{before:state,after:next.state,path,action,effect:next.effect})
    if (hit) goals.add(digest([...path,action]))
    trace.push(digest([path,action,ordered(next),observations,Boolean(hit)]))
    deepest = Math.max(deepest,path.length+1)
    // A journal-only reference may materialize its entire state at read time.
    // A mere append on a rejected action is insufficient evidence of progress.
    let moved = diff.writes.length>0
    if (!moved && journalOnly) {
      const open = s=>checked(app.observe(structuredClone(s),null))
      const before = open(state), after = open(next.state)
      moved = !equal(before,after)
      trace.push(digest(ordered([before,after])))
    }
    if (moved) progressed.add(action)
    else unchanged++
    const signature = digest([action,diff.writes,diff.grows,diff.shrinks,changes,ordered(next.effect)])
    branches.add(signature)
    const impact = changes.reduce((n,k)=>n+weights[policy.checks[k]],0)
    return {action,state:next.state,writes:diff.writes,changes,signature,impact,moved,hit}
  }

  // Store only bounded token sequences and field names. Values remain inside the adapter.
  function offer(path,edge,kind,cut) {
    const full = [...path,edge.action]
    const end = enabled ? [] : readers.filter(a=>a!==edge.action)
    if (full.length===1 && !end.length) return
    const save = Math.min(Math.max(1,cut),full.length+(end.length ? 0 : -1))
    const prefix = full.slice(0,save), steps = full.slice(save).concat(end)
    const id = key(prefix,steps)
    const rule = edge.hit ? 'target' : kind
    const priority = edge.impact + (edge.moved ? 1 : 0) + (edge.hit ? 100 : 0)
    const previous = candidates.get(id)
    if (previous && previous.priority>=priority) return
    const fields = [...new Set(edge.writes.concat(edge.changes))].slice(0,12)
    candidates.set(id,{rule,prefix,steps,fields,priority,signature:edge.signature,
      tie:unit(seed,id),length:full.length})
  }

  // Expand the reference's active paths first. Do not allow one seed history to monopolize the walk.
  const allowance = Math.floor(budget/3)
  for (const sequence of variations(policy,readers,seed,depth)) {
    if (spent+sequence.length>allowance) break
    let state = initial, path = [], count = 0, edge
    for (const token of sequence) {
      edge = inspect(state,path,token)
      if (!edge) break
      if (edge.moved) count++
      if (edge.hit) offer(path,edge,'target',path.length)
      path = [...path,token]
      state = edge.state
    }
    if (edge && count>=2 && count*2>=sequence.length) {
      const cut = 1+Math.floor(unit(seed,path)*(path.length-1))
      offer(path.slice(0,-1),edge,'alternate-route',cut)
    }
  }

  let walks = 0
  while (spent<budget) {
    let path = [], state = initial
    walks++
    for (let i=0;i<depth && spent<budget;i++) {
      const options = []
      const offset = Math.floor(unit(seed,[walks,path])*actions.length)
      for (let j=0;j<actions.length && spent<budget;j++) {
        const edge = inspect(state,path,actions[(j+offset)%actions.length])
        if (edge) options.push(edge)
      }
      // Distinct available effects separate contexts with the same previous command.
      const context = digest(options.filter(x=>x.moved).map(x=>x.signature).sort())
      let best, score = -Infinity
      for (const edge of options) {
        if (edge.hit) offer(path,edge,'target',path.length)
        if (!edge.moved) {
          if (path.length>=2 && !pilot.readers.includes(edge.action) && progressed.has(edge.action))
            offer(path,edge,'guard-control',path.length)
          continue
        }
        const keys = [context+edge.signature,JSON.stringify([path.at(-1),edge.action]),edge.signature]
        const value = keys.reduce((sum,k,i)=>sum+[6,2,4][i]/(1+(visits.get(k)??0)),0) +
          Math.min(3,edge.impact)+unit(seed,[walks,path,edge.action])*4
        if (value>score) { best = {edge,keys}; score = value }
        if (path.length>=2 && edge.impact) offer(path,edge,'observable',path.length)
      }
      if (!best) break
      const {edge,keys} = best
      for (const k of keys) visits.set(k,(visits.get(k)??0)+1)
      if (path.length>=1) {
        const cut = 1+Math.floor(unit(seed,[path,edge.action])*path.length)
        offer(path,edge,path.length>=5 ? 'deep-route' : 'reach',cut)
        if (readers.length && edge.impact) offer(path,edge,'saved-route',path.length+1)
      }
      state = edge.state
      path = [...path,edge.action]
    }
    if (!path.length) break
  }

  const stats = {depth,budget,spent,transitions,walks,deepest,blocked,unchanged,
    observedEffects:branches.size,progressed:[...progressed].sort(),disabled:[...disabled].sort(),
    exhausted:spent===budget,targetRequested:Boolean(target),guarded:Boolean(enabled),trace:digest(trace)}
  // Rank one representative per effect signature before taking another of the same kind.
  const selected = [], groups = new Map()
  for (const item of candidates.values()) {
    if (!groups.has(item.rule)) groups.set(item.rule,[])
    groups.get(item.rule).push(item)
  }
  function rank(a,b) {
    return b.priority-a.priority || (a.rule==='target' ? a.length-b.length : 0) || a.tie-b.tie
  }
  for (const rows of groups.values()) {
    const counts = new Map()
    for (const item of rows.sort(rank)) {
      item.round = counts.get(item.signature) ?? 0
      counts.set(item.signature,item.round+1)
    }
    rows.sort((a,b)=>a.round-b.round || rank(a,b))
  }
  const order = ['target','alternate-route','deep-route','observable','saved-route','reach','guard-control']
  for (let i=0;i<48;i++) for (const name of order) {
    const item = groups.get(name)?.[i]
    if (item && selected.length<192) {
      const {rule,prefix,steps,fields} = item
      selected.push({rule,prefix,steps,fields})
    }
  }
  return {...stats,candidates:candidates.size,tests:selected,goals:[...goals]}
}

export function journeys(policy,pilot,app,request) {
  limits(request,app)
  const first = search(policy,pilot,app,request)
  need(digest(first)===digest(search(policy,pilot,app,request)),'Unstable guided search. Check the reference and predicates')
  return {...first,executions:2}
}

// Keep complementary probes from the original inference, without counting the same case twice.
export function blend(base,route,regressions,pilot,checks) {
  const seen = new Set(),tests = []
  function add(test) {
    if (!test) return
    const id = key(test.prefix,test.steps)
    if (seen.has(id)) return
    seen.add(id)
    if (tests.length<192) tests.push(test)
  }
  regressions.forEach(add)
  const guided = route?.tests ?? []
  // When a cycle has several possible consumers, bring the one that actually changed
  // a joint observation forward alongside its control. Do not assume a shared name implies it.
  let baseline = base
  if (route) {
    const joint = new Set(pilot.facts.filter(f=>f.changes.some(k=>checks[k]==='joint')).map(f=>f.action))
    const partners = new Map()
    for (const item of base) {
      if (!partners.has(item.rule) && [...item.prefix,...item.steps].some(a=>joint.has(a))) partners.set(item.rule,item)
    }
    baseline = base.flatMap(item=>[item,partners.get(item.rule)]).filter(Boolean)
    baseline = [...new Set(baseline)]
  }
  const stride = pilot?.facts.some(x=>x.grows.length) ? 1 : 2
  for (let i=0;i<Math.max(baseline.length,guided.length);i++) {
    add(guided[i])
    if (i%stride===0) add(baseline[i/stride])
  }
  base.forEach(add)
  return {tests,overflow:seen.size-tests.length}
}

// Reuse reviewed reductions only as inputs. Independent expectations must be collected again.
export function remembered(policy,examples,retained) {
  need(Array.isArray(examples) && examples.length<=24,'Use up to 24 reviewed reproductions')
  return examples.map(entry=>{
    const {result,pin} = entry ?? {}
    const r = result?.reproduction
    const valid = xs=>Array.isArray(xs) && xs.length<=64 && xs.every(t=>policy.explore.actions.includes(t))
    const witness = result?.witness
    function subsequence(xs,original) {
      if (!valid(original)) return false
      let i=0
      for (const token of original) if (token===xs[i]) i++
      return i===xs.length
    }
    need(r && result.decision==='exposed' && digest(result)===pin &&
      typeof r.trace_sha256==='string' && /^[a-f0-9]{64}$/.test(r.trace_sha256) &&
      result.witness?.lane===r.lane && ['fresh','resume','rebuild','rollback'].includes(r.lane) &&
      (r.lane!=='rollback' || policy.rollback) && valid(r.prefix) && valid(r.actions) &&
      subsequence(r.prefix,witness.prefix) && subsequence(r.actions,witness.actions) &&
      witness.actions.at(-1)===r.actions.at(-1) && witness.length===witness.prefix.length+witness.actions.length &&
      Array.isArray(r.fields) && r.fields.length && r.fields.every(f=>Object.hasOwn(policy.checks,f)) &&
      digest(r.fields)===digest(witness.fields ?? null) &&
      r.length===r.prefix.length+r.actions.length && r.length<=64 &&
      (r.lane==='fresh')===(r.prefix.length===0),'Review the pin, lane and actions of each reproduction')
    // A longer retained case already observes the failure at its original checkpoint.
    // For a restart even a one-token change on the write side would be a different case.
    const paths = retained ? retained.paths.filter(p=>p.lane==='resume') : policy.histories
    const covered = paths.find(({prefix,steps})=>{
      if (prefix.length>32 || steps.length>32) return false
      if (r.lane!=='fresh' && key(prefix,[])!==key(r.prefix,[])) return false
      const sequence = r.lane==='fresh' ? prefix.concat(steps) : steps
      return r.actions.every((a,i)=>sequence[i]===a)
    })
    if (covered) return {rule:'regression',prefix:covered.prefix,steps:covered.steps,fields:r.fields}
    let prefix = [...r.prefix], steps = [...r.actions]
    // A fresh run needs a synthetic cut. A mismatch at opening needs a following action
    // for the other lanes. Neither changes the observed failing prefix.
    if (r.lane==='fresh') prefix = steps.splice(0,Math.max(1,steps.length-32))
    if (!steps.length) steps.push(policy.histories[0].steps[0])
    need(prefix.length<=32 && steps.length<=32,'Split long regressions into separate studies')
    return {rule:'regression',prefix,steps,fields:r.fields}
  })
}
