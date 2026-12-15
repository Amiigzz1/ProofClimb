// Generate candidate contrasts from roles, object histories and separate readers.
// A contrast is a question. Only a contract or an independent run can answer it.
import { mineProcess } from './process.mjs'
import { traceOrigins } from './origins.mjs'
import { need, digest } from './progress.mjs'

export function relationTests(original,policy,pilot,config) {
  need(pilot && config && Object.getPrototypeOf(config)===Object.prototype &&
    Reflect.ownKeys(config).every(k=>['limit','records','output','executions'].includes(k)),
    'Supply relation options and a trusted local model')
  const {limit=32,records,output,executions} = config
  need(Number.isSafeInteger(limit) && limit>=1 && limit<=64,'Choose a relation limit from 1 to 64')
  need((records===undefined)===(output===undefined),'Supply both records and an output revision')
  need(records!==undefined || executions===undefined,'Execution IDs require revision records')
  const {actions,transfers=[],motifs=[]} = policy.explore
  const traces = original.paths.filter(p=>p.lane==='fresh')
  const events = traces.flatMap((p,i)=>p.steps.map((action,j)=>({
    id:i+'.'+j,action,objects:[{type:'path',id:String(i)}]
  })))
  const graph = mineProcess(events)
  const support = new Map(graph.edges.map(e=>[JSON.stringify([e.from,e.to]),e.support]))
  const score = (a,b)=>support.get(JSON.stringify([a,b])) ?? 0
  const groups = new Map(), seen = new Set()
  const origins = records && traceOrigins(records,output)
  const {facts,readers,toggles} = pilot
  const clocks = pilot.clocks.filter(c=>c.field===pilot.clocks[0].field).sort((a,b)=>a.amount-b.amount)
  const short = clocks[0]?.action, long = clocks.at(-1)?.action
  const owners = toggles.filter(t=>facts.find(f=>f.action===t).writes.length===1)
  const switcher = owners[0]
  const inspect = readers.slice(0,2)
  const moving = new Set(transfers.map(t=>t.transfer))
  const starts = facts.filter(f=>f.enabledAfter?.length===0 && f.writes.length &&
    !toggles.includes(f.action) && !pilot.clocks.some(c=>c.action===f.action)).slice(0,4).map(f=>f.action)
  const pairs = starts.flatMap(a=>starts.filter(b=>a!==b).map(b=>[a,b]))
  const sequences = [...motifs.map(m=>m.cycle),...motifs.map(m=>m.finish)]
  const actionsAtEnd = [...new Set(sequences.map(s=>s?.at(-1)).filter(Boolean))]
  const finalizers = actionsAtEnd.filter(t=>!moving.has(t) && !owners.includes(t) &&
    !pilot.clocks.some(c=>c.action===t) && !readers.includes(t))
  const delayed = facts.filter(f=>f.enabledAfter?.some(t=>clocks.some(c=>c.action===t)))
  const handoffs = [...moving].map(t=>facts.find(f=>f.action===t))
  function contrast(rule,base,changed,tail,originalTail=tail) {
    const source = [...base,...originalTail], followup = [...changed,...tail]
    if (!changed.length || !tail.length || changed.length>32 || tail.length>32 ||
        !source.length || source.length>64 || ![...source,...followup].every(t=>actions.includes(t))) return
    const key = digest([changed,tail])
    if (seen.has(key) || digest(source)===digest(followup)) return
    seen.add(key)
    if (!groups.has(rule)) groups.set(rule,[])
    groups.get(rule).push({rule,prefix:changed,steps:tail,fields:[],source})
  }
  // Use a declared revision chain to probe adjacent decisions in both orders.
  if (origins) {
    // Multiple fields can come from one execution. Never infer event identity
    // by matching action names, which would merge legitimate repetitions.
    need(Array.isArray(executions) && executions.length===records.length,
      'Map each field revision to its execution ID in event order')
    const relevant = new Set(origins.ancestry.map(r=>r.id))
    const chain = [], seenEvents = new Set()
    let prior, activity, included
    for (const [i,row] of records.entries()) {
      const event = executions[i]
      need(typeof event==='string' && event.trim() && event.length<=128,'Supply a named execution ID')
      if (event!==prior) {
        need(!seenEvents.has(event),'Group each execution contiguously')
        seenEvents.add(event)
        prior = event
        activity = row.activity
        included = false
      }
      need(row.activity===activity,'Use one action token per execution')
      if (!included && relevant.has(row.id)) {
        chain.push(activity)
        included = true
      }
    }
    need(chain.length<=64 && chain.every(t=>actions.includes(t)),'Map at most 64 ancestral activities to declared tokens')
    for (let i=1;i<chain.length;i++) {
      const other = chain.slice()
      ;[other[i-1],other[i]] = [other[i],other[i-1]]
      const cut = Math.min(32,Math.max(i,chain.length-32))
      contrast('revision-order',chain.slice(0,cut),other.slice(0,cut),other.slice(cut),chain.slice(cut))
    }
  }
  // Insert a second item before committing. Vary which participant owns it.
  for (const end of finalizers) {
    for (const a of starts) {
      if (switcher) contrast('shared-input',[a,switcher],[a,switcher,a],[end,...inspect])
      for (const b of starts) if (a!==b)
        contrast('blocked-head',[a,b],[a,a,b],[end,...inspect])
    }
  }
  // A saved collection can collapse distinct deadlines into the first one.
  if (short) for (const a of starts)
    contrast('age-cohort',[a,a],[a,short,a],[...inspect,long,...inspect])
  // Reorder old and new records before moving one through another queue.
  for (const transfer of handoffs) {
    const move = transfer.action
    const path = transfer.enabledAfter ?? []
    if (switcher && short && long) for (const a of starts) {
      contrast('staggered-age',[a,switcher,a,switcher],[a,short,switcher,a,switcher],
        [move,long,...inspect])
    }
    // Read a pending transaction through both old and new readers. Repeat the
    // handoff before reversing it to separate current rights from older rights.
    if (path.length>=2 && starts.includes(path[0])) {
      const route = [...path.slice(1),move], post = route[0]
      const rev = facts.filter(f=>f.enabledAfter?.includes(post) && f.action!==move &&
        !clocks.some(c=>c.action===f.action)).map(f=>f.action)
      const undo = motifs.filter(m=>m.handoff?.includes(move) || m.cycle.includes(move))
        .flatMap(m=>m.undo ?? []).find(a=>!rev.includes(a))
      for (const [a,b] of pairs) {
        const issued = [a,...route]
        const queue = [a,post,b,post]
        contrast('pending-order',[b,post,a,post],queue,[...rev.slice(0,1),...route.slice(1),...inspect])
        contrast('queue-priority',[b,a,post,post],[a,b,post,post],[...route.slice(1),...inspect])
        if (short) contrast('late-accept',[a,post],[a,post,short],[...route.slice(1),...inspect])
        if (long) contrast('pending-close',issued,[...issued,post],[long,...inspect])
        for (const remove of facts.filter(f=>f.shrinks.length && f.enabledAfter?.length===1).slice(0,2))
          contrast('pending-remove',[a,b],[a,post,b],[remove.action,...inspect])
        if (undo) {
          contrast('pending-right',issued,[...issued,post],[...rev.slice(0,1),undo,...inspect])
          contrast('rights-stack',issued,[...issued,...route],[undo,...inspect,switcher,undo,...inspect])
        }
      }
    }
  }
  // Repeat a productive operation across a clock boundary, then vary the other
  // participant or insert a handoff between two writes to the same field.
  const writers = facts.filter(f=>f.enabledAfter?.length===1 && starts.includes(f.enabledAfter[0]) &&
    !moving.has(f.action) && !f.shrinks.length && !motifs.some(m=>m.undo?.includes(f.action)))
  if (short) for (const {action:write} of writers) for (const a of starts) {
    const first = [a,write], second = [...first,short,write]
    contrast('repeat-limit',first,second,[short,write,...inspect])
    if (!switcher) continue
    for (const end of finalizers) for (const b of starts) if (a!==b)
      contrast('unequal-work',first,second,[switcher,b,end,...inspect])
    for (const move of moving)
      contrast('writer-change',first,[...first,move],[short,switcher,write,...inspect])
  }
  // For delayed completion, build two eligible predecessors and vary the
  // later party. One predecessor cannot distinguish first from last.
  if (switcher) for (const end of delayed) {
    const row = [...end.enabledAfter,end.action]
    const reversal = facts.find(f=>f.enabledAfter?.includes(end.action) &&
      f.shrinks.some(field=>end.grows.includes(field)))
    if (reversal) for (const b of starts) if (b!==row[0]) {
      const cycle = [...row,switcher,b,long,end.action]
      contrast('renew-match',cycle,[...cycle,reversal.action],[end.action,...inspect])
    }
    for (const b of starts) if (b!==row[0]) for (const c of clocks.slice(0,4))
      contrast('competing-priors',row,[...row,...row],[switcher,b,c.action,end.action,...inspect])
  }
  // Prefer missing reversals, then observed reversals with unequal support.
  const ranked = graph.edges.filter(e=>e.from!==e.to)
    .sort((a,b)=>score(a.to,a.from)-score(b.to,b.from) || b.support-a.support)
  for (const edge of ranked.slice(0,64)) {
    const [i,j] = edge.sample[0].split('.').map(Number)
    const seq = traces[i].steps, pre = seq.slice(0,j)
    contrast('swap-edge',[...pre,edge.from,edge.to],[...pre,edge.to,edge.from],
      [...seq.slice(j+2,j+5),...inspect])
  }
  const tests = [], cases = []
  // When role-specific contrasts exist, reserve space for the previous search.
  if (groups.size>1) groups.get('swap-edge')?.splice(6)
  const capacity = [...groups.values()].reduce((n,g)=>n+g.length,0)
  for (let i=0;tests.length<Math.min(limit,capacity);i++) for (const group of groups.values()) {
    if (tests.length===limit || !group[i]) continue
    const {source,...test} = group[i]
    tests.push(test)
    cases.push({id:test.rule+'-'+tests.length,source,followup:[...test.prefix,...test.steps]})
  }
  return {tests,cases,omitted:seen.size-tests.length,events:events.length,edges:graph.edges.length,
    conflicts:graph.conflicts.length,processPin:digest(graph),originPin:origins?.pin ?? null,
    ...(origins ? {executionPin:digest(executions)} : {})}
}
