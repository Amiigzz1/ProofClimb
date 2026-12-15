// Translate finite timing choices and actor orders to complete continuity groups.
// Roles, deadlines and dependencies inferred from a pilot remain hypotheses.
import { branchCases, solveFinite } from './finite.mjs'
import { schedules } from './schedules.mjs'
import { digest, need } from './progress.mjs'

const sequence = n=>Array.from({length:n},(_,i)=>i)
const shared = (a,b)=>a.some(k=>b.includes(k))

export function prepareScenarios(config,policy,adapter) {
  need(adapter && config && Object.getPrototypeOf(config)===Object.prototype &&
    Reflect.ownKeys(config).every(k=>['actors','before','limit'].includes(k)),
    'Use a trusted model and scenario options')
  const {limit=24,actors,before=[]} = config
  need(Number.isSafeInteger(limit) && limit>=1 && limit<=64,'Use a scenario limit of 1 to 64')
  if (actors===undefined) {
    need(!Object.hasOwn(config,'before'),'Declare actors for scheduling constraints')
    return {limit}
  }
  const program = schedules(actors,{before,limit,seed:policy.explore.seed})
  const labels = Object.values(actors).flat()
  need(labels.length>=2 && new Set(labels).size===labels.length &&
    labels.every(x=>policy.explore.actions.includes(x)),
    'For plan integration give each scheduled event a distinct declared token')
  return {limit,program}
}

// Consider both sides of the deadline and distinguish synchronized from staggered progress.
function timing(clocks,edge,stats) {
  const domain = sequence(edge+1)
  const report = branchCases({early:domain,late:domain},fork=>{
    const sum = {early:1,late:1}
    if (fork({terms:sum,op:'<',value:edge})) return 'before'
    if (fork({terms:sum,op:'>',value:edge})) return 'after'
    if (fork({terms:{early:1,late:-1},op:'=',value:0})) return 'simultaneous'
    return 'staggered'
  },{budget:4096})
  stats.visited+=report.visited
  stats.infeasible+=report.infeasible
  if (!report.complete) stats.truncated=true
  const lengths = clocks.map(c=>c.amount)
  const cache = new Map()
  function span(n) {
    if (cache.has(n)) return cache.get(n)
    const terms = {}, domains = {}, count = {}
    lengths.forEach((length,i)=>{
      terms['d'+i] = length
      domains['d'+i] = sequence(1+Math.min(16,Math.floor(n/length)))
      count['d'+i] = 1
    })
    let result = null, remaining = 1024
    for (let width=Math.ceil(n/Math.max(...lengths));width<=Math.min(n,16);width++) {
      if (!remaining) { stats.truncated=true; break }
      const res = solveFinite(domains,[{terms,op:'=',value:n},{terms:count,op:'=',value:width}],
        {limit:1,budget:remaining})
      stats.visited+=res.visited
      remaining-=res.visited
      if (res.decision==='unknown') { stats.truncated=true; break }
      if (res.models.length) {
        result = clocks.flatMap((c,i)=>Array(res.models[0]['d'+i]).fill(c.action))
        break
      }
    }
    cache.set(n,result)
    return result
  }
  const cuts = report.cases.map(c=>({kind:c.result,...c.model}))
  return {span,cuts}
}

export function scenarios(policy,source,pilot,{limit,program}) {
  const {seed} = policy.explore
  const {facts,readers,toggles,cycles} = pilot
  const buckets = new Map(), seen = new Set()
  const stats = {visited:0,infeasible:0,truncated:false,scheduleNodes:program?.spent ?? 0,
    schedules:program?.cases.length ?? 0,partialSchedules:program ? !program.complete : false}
  function offer(rule,prefix,steps) {
    if (!prefix?.length || !steps?.length || prefix.length>32 || steps.length>32) return
    const key = digest([prefix,steps])
    if (seen.has(key)) return
    seen.add(key)
    if (!buckets.has(rule)) buckets.set(rule,[])
    buckets.get(rule).push({rule,prefix,steps,fields:[]})
  }
  for (const {steps} of program?.cases ?? []) offer('ordered',steps.slice(0,1),steps.slice(1))
  const inspect = readers.slice(0,2)
  const clocks = [...pilot.clocks].filter(c=>c.field===pilot.clocks[0].field)
    .sort((a,b)=>a.amount-b.amount).slice(0,4)
  const clock = new Set(pilot.clocks.map(c=>c.action))
  const writes = facts.filter(f=>f.enabledAfter?.length===0 && !clock.has(f.action) &&
    !toggles.includes(f.action) && f.writes.length)
  const starts = writes.slice(0,4).map(f=>f.action)
  const reverse = facts.find(f=>f.enabledAfter?.length &&
    writes.some(w=>shared(f.grows,w.shrinks) && shared(f.shrinks,w.grows)))
  const redo = reverse && facts.find(f=>f.enabledAfter?.includes(reverse.action) &&
    shared(f.grows,reverse.shrinks) && shared(f.shrinks,reverse.grows))
  const swap = toggles[0], tick = clocks[0]?.action
  const terminal = facts.filter(f=>f.enabledAfter?.some(a=>clock.has(a)) && f.shrinks.length)
  const pair = starts.slice(0,2)
  if (pair.length===1) pair.push(pair[0])
  // Exercise a save with two pending reversals and deeper independent edit histories.
  if (reverse && pair.length) {
    const undo = reverse.action
    if (redo) offer('restore-order',[...pair,undo,undo],[redo.action,...inspect,redo.action,...inspect])
    for (const width of [3,2,4,1,5]) {
      const first = Array(width).fill(pair[0]), second = Array(width).fill(pair[1])
      const prefix = first.concat(swap ? [swap] : [],second)
      offer('history-depth',prefix,Array(2*width).fill(undo).concat(inspect))
    }
  }
  // Change filing order relative to the modeled clock. A gap in one stream
  // must be distinguishable from removing that item and shifting the others.
  if (tick && pair.length) for (const [a,b] of [pair,[...pair].reverse()]) {
    for (const end of terminal.slice(0,2)) offer('release-order',[b,a],[tick,end.action,...inspect,tick,end.action])
    if (swap) offer('offset-read',[b,tick,swap],[b,a,tick,...inspect,tick])
  }

  // A second commit can silently replace an aggregate from a previous successful cycle.
  for (const outcome of pilot.rules.filter(r=>r.changes.some(k=>policy.checks[k]==='joint')).slice(0,4)) {
    for (const end of terminal.slice(0,2)) {
      const cycle = [...outcome.after,outcome.action,end.action]
      offer('commit-again',cycle,cycle.concat(inspect))
      offer('commit-empty',cycle,[...end.enabledAfter,end.action,...inspect])
    }
  }

  const thresholds = [...new Set(source.entries.filter(e=>starts.includes(e.action)).flatMap(e=>e.bounds)
    .filter(n=>Number.isSafeInteger(n) && n>=2 && n<=24))]
  if (clocks.length && starts.length && swap) {
    const shift = facts.find(f=>f.enabledAfter?.some(t=>starts.includes(t)) &&
      f.writes.some(k=>facts.find(x=>x.action===swap).writes.includes(k)))
    const pause = cycles.find(c=>c.setup.length===2 && starts.includes(c.setup[0]) &&
      c.reset.length===1 && !starts.includes(c.reset[0]) && !clock.has(c.action))
    const edges = thresholds.length ? thresholds.slice(0,2) : [Math.min(24,2*clocks.at(-1).amount)]
    for (const edge of edges) {
      const {span,cuts} = timing(clocks,edge,stats)
      const duration = span(edge)
      if (!duration) continue
      for (const a of starts) {
        const together = [a,swap,a]
        for (const c of cuts) {
          if (!c.early || !c.late) continue
          const left = span(c.early), right = span(c.late)
          if (left && right) offer('split-clock',together.concat(left),right.concat(inspect))
        }
        if (pause) {
          offer('joint-expiry',[a,pause.action,swap,a,pause.action],duration.concat(inspect))
          const recover = pause.reset[0]
          offer('staggered-run',[a,tick,pause.action,swap,a],[tick,swap,recover,tick,...inspect])
        }
        if (shift) for (const peer of starts)
          offer('live-exchange',[a,tick,swap,peer],[shift.action,...inspect,tick,...inspect])
        for (const c of clocks) {
          if (c.amount>=edge) continue
          const wait = span(edge-c.amount)
          if (wait) offer('repeat-window',together.concat(c.action),wait.concat(together,c.action,inspect))
        }
        for (const n of [edge,edge-1,edge+1]) {
          const wait = span(n)
          if (wait) offer('due',together,wait.concat(inspect))
        }
      }
    }
  }
  // Separate the two logical streams of an observed handoff. This is an alternative
  // ordering of declared tokens. No independence or real thread scheduling is assumed.
  for (const h of policy.histories.slice(0,4)) {
    const path = h.prefix.concat(h.steps)
    const at = path.findIndex(a=>toggles.includes(a) || policy.explore.transfers.some(t=>t.transfer===a))
    if (at<=0 || path.length>32 || at===path.length-1) continue
    const trace = schedules({left:path.slice(0,at),right:path.slice(at)},{limit:12,budget:512,seed})
    stats.scheduleNodes+=trace.spent
    stats.schedules+=trace.cases.length
    if (!trace.complete) stats.partialSchedules=true
    for (const c of trace.cases) offer('weave',c.steps.slice(0,at),c.steps.slice(at))
  }
  const tests = []
  for (let i=0;i<limit && tests.length<limit;i++) for (const rows of buckets.values()) {
    if (rows[i] && tests.length<limit) tests.push(rows[i])
  }
  return {...stats,tests,thresholds:thresholds.slice(0,2),omitted:seen.size-tests.length}
}
