// Rank different questions in rounds so a large action family cannot consume the entire plan.
const unique = xs => [...new Set(xs)]
const common = (a,b) => a.filter(k=>b instanceof Set ? b.has(k) : b.includes(k))
const intersects = (a,b) => a.some(k=>b.includes(k))

export function proposals(actions, entries, relations, pilot) {
  const families = new Map(), seen = new Set()
  const skipped = new Set()
  function ask(rule,prefix,steps,fields) {
    const key = JSON.stringify([prefix,steps])
    if (!prefix.length || !steps.length || seen.has(key)) return
    if (!families.has(rule)) families.set(rule,[])
    const family = families.get(rule)
    if (prefix.length>32 || steps.length>32 || family.length>=64) { skipped.add(key); return }
    skipped.delete(key)
    seen.add(key)
    family.push({rule,prefix,steps,fields:unique(fields).slice(0,12)})
  }
  const facts = actions.map(action=>{
    const sites = entries.filter(e=>e.action===action)
    const observation = pilot?.facts.find(x=>x.action===action)
    const reads = unique(sites.flatMap(x=>x.reads))
    const writes = unique(sites.flatMap(x=>x.writes).concat(observation?.writes ?? []))
    const bounds = unique(sites.flatMap(x=>x.bounds))
    return {action,reads,writes,bounds,setup:[...observation?.enabledAfter ?? [],action]}
  })
  // Where multiple operations share an effect, contrast the first and last option first.
  const extremes = list=>list.length<3 ? list : [list[0],list.at(-1),...list.slice(1,-1)]
  const readers = pilot?.readers.slice(0,3) ?? []
  const toggles = pilot?.toggles.slice(0,2) ?? []
  const clocks = pilot?.clocks ?? []
  const timed = clocks.map(c=>c.action)
  const writers = pilot?.facts.filter(f=>f.grows.length && !timed.includes(f.action)) ?? []
  // Use producers before consumers and compensations. Rotate between stores before
  // spending the remaining budget on similar alternatives to one operation.
  writers.sort((a,b)=>a.shrinks.length-b.shrinks.length || a.enabledAfter.length-b.enabledAfter.length)
  const stores = new Map()
  for (const writer of writers) {
    const key = writer.grows.join('.')
    if (!stores.has(key)) stores.set(key,[])
    stores.get(key).push(writer)
  }
  const ordered = []
  for (let i=0;i<writers.length;i++) for (const group of stores.values()) if (group[i]) ordered.push(group[i])
  for (const writer of ordered) {
    const {action,grows} = writer
    const event = facts.find(f=>f.action===action)
    const start = event.setup
    const cycle = pilot.cycles.find(c=>c.action===action)
    const consumers = pilot.facts.filter(x=>x.action!==action && !timed.includes(x.action) && intersects(x.shrinks,grows))
    const drains = consumers.filter(x=>!x.grows.length)
    const preferred = drains.length ? drains : consumers
    const related = facts.filter(f=>intersects(f.reads,grows) || f.action===action)
    const bounds = unique(related.flatMap(f=>f.bounds))
    const order = [...clocks].sort((a,b)=>a.amount-b.amount)
    const delays = order.filter(x=>related.some(f=>f.reads.includes(x.field)) ||
      pilot.facts.some(f=>f.action===x.action && intersects(f.shrinks,grows)))
    const steps = delays.length ? delays : order
    // Exercise an existing entry after a second issue and after a consumption and reversal.
    for (const tick of steps.slice(0,1)) {
      const options = steps.filter(x=>x.field===tick.field)
      const edge = options.find(x=>bounds.includes(x.amount) && x.amount>tick.amount) ?? options[1] ?? tick
      const waits = unique([edge.action,tick.action,...options.map(x=>x.action)]).slice(0,4)
      for (const wait of waits) {
        if (readers.length) ask('read-at-limit',[...start,wait],readers,grows)
        if (cycle) ask('staggered',[...start,wait,...cycle.reset,action],[tick.action,...readers],grows)
        for (const other of preferred.slice(0,4)) {
          const op = other.action
          ask('aged-import',[...start,tick.action],[wait,op,...readers],grows)
          ask('deadline',[...start,wait],[op,...readers],grows)
        }
        for (const debit of consumers.filter(x=>x.grows.length).slice(0,4)) {
          for (const refund of writers.filter(x=>intersects(x.grows,grows) && intersects(x.shrinks,debit.grows)).slice(0,2)) {
            ask('returned-age',[...start,tick.action,debit.action],[refund.action,wait,...readers],[...grows,...debit.grows])
            for (const move of toggles) {
              ask('return-owner',[...start,debit.action,move],[refund.action,...readers],grows)
            }
          }
        }
      }
    }
    if (preferred.length && cycle) {
      for (const alternative of extremes(writers.filter(x=>intersects(x.grows,grows) && x!==writer))) {
        if (alternative.enabledAfter.length!==writer.enabledAfter.length) continue
        for (const op of preferred.slice(0,4)) {
          ask('mixed-cycle',[...start,...cycle.reset,alternative.action,op.action],[...readers,op.action],grows)
        }
      }
    }
    for (const other of extremes(consumers).slice(0,8)) {
      const op = other.action
      const fields = common(grows,other.shrinks)
      if (readers.length && !other.grows.length) ask('saved-effect',[...start,op],readers,fields)
      if (steps.length && drains.length) ask('after-tick',[...start,steps[0].action],[op,...readers],fields)
      if (cycle && (!other.grows.length || drains.length)) {
        const again = [...cycle.reset,action]
        ask('unwind',[...start,...again],[op,op,...readers],fields)
        ask('aggregate',start,[...again,op,...readers],fields)
        for (const move of toggles) {
          ask('split-ledger',[...start,move],[...again,op,...readers],fields)
          ask('late-switch',[...start,...again],[move,op,...readers],fields)
        }
      }
      for (const move of toggles) ask('change-holder',[...start,move],[op,...readers],fields)
      ask('drain',start,[op,...readers],fields)
      if (other.grows.length && (!writer.shrinks.length || !drains.length)) {
        const finishes = pilot.facts.filter(x=>intersects(other.grows,x.shrinks) && !timed.includes(x.action))
          .sort((a,b)=>a.grows.length-b.grows.length)
        for (const f of finishes.slice(0,4)) {
          if (!f.grows.length) {
            ask('post-and-read',[...start,op,f.action],[...readers,op],fields)
            for (const move of toggles) ask('save-owner',[...start,op,move,f.action],readers,fields)
          }
          ask('downstream',[...start,op],[f.action,...readers],[...fields,...other.grows])
          for (const move of toggles) ask('move-between',[...start,op,move],[f.action,...readers],fields)
          for (const reset of pilot.facts.filter(x=>x.enabledAfter?.at(-1)===f.action)) {
            ask('next-period',[...start,op,f.action],[reset.action,op,f.action,...readers],fields)
          }
        }
      }
    }
  }
  // Keep the contexts in which later effects were observable. Probe either side of that event.
  for (const {prefix,action,tail,impacts} of pilot?.checkpoints ?? []) {
    ask('before-effect',prefix,[action,...readers,...tail],impacts)
    ask('after-effect',[...prefix,action],[...readers,...tail],impacts)
    ask('repeat-effect',prefix,[action,action,...readers,...tail],impacts)
    for (const toggle of toggles) {
      ask('switch-effect',[...prefix,toggle],[action,toggle,...readers,...tail],impacts)
    }
  }
  // Runtime guards, repeatable writers and their negative controls.
  for (const f of pilot?.facts ?? []) {
    if (f.enabledAfter?.length===1) {
      const from = facts.find(x=>x.action===f.enabledAfter[0])
      for (const alt of facts.filter(x=>x!==from && x.setup.length===1 && intersects(x.writes,from.writes))) {
        ask('alternate-setup',alt.setup,[f.action,...readers],from.writes)
      }
    }
    if (f.enabledAfter?.length) ask('prerequisite',f.enabledAfter,[f.action,...readers],f.writes)
    if (f.enabledAfter && f.unchangedAfter?.length) ask('guard',f.unchangedAfter,[f.action,...readers],f.writes)
  }
  for (const c of pilot?.cycles ?? []) {
    const fields = facts.find(f=>f.action===c.action).writes
    ask('repeat-cycle',c.setup,[...c.reset,c.action,...readers],fields)
    for (const toggle of toggles) ask('move-cycle',c.setup,[toggle,...c.reset,c.action,...readers],fields)
  }
  // Foreign key matches are intentionally exact. Do not invent joins on a generic id.
  for (const rel of relations) {
    const child = [rel.source,...rel.columns.map(x=>x.source).filter(x=>x!=='id')]
    const parent = [rel.target,...rel.columns.map(x=>x.target).filter(x=>x && x!=='id')]
    const owners = facts.filter(f=>intersects(f.writes,parent)).slice(0,8)
    const dependents = facts.filter(f=>intersects([...f.reads,...f.writes],child)).slice(0,8)
    for (const a of owners) for (const b of dependents) {
      if (a===b) continue
      ask('foreign-key',a.setup,[...b.setup,a.action,...readers],[...parent,...child])
      ask('orphan-control',b.setup,[...a.setup,b.action,...readers],[...parent,...child])
    }
  }
  const indexed = facts.map(b=>({...b,readSet:new Set(b.reads),writeSet:new Set(b.writes)}))
  for (const a of indexed) {
    if (!a.writes.length) continue
    for (const b of indexed) {
      if (a===b) continue
      const fields = common(a.writes,b.readSet)
      if (fields.length) {
        ask('write-read',a.setup,[b.action,...readers],fields)
        ask('writer-retry',[...a.setup,b.action],[a.action,b.action,...readers],fields)
      }
      const shared = common(a.writes,b.writeSet)
      if (shared.length) ask('interleave',a.setup,[b.action,a.action,...readers],shared)
    }
    for (const n of a.bounds.filter(x=>x<=12)) {
      ask('near-limit',[...a.setup,...Array(n-1).fill(a.action)],[a.action,a.action,...readers],a.writes)
    }
    ask('repeat',a.setup,[a.action,...readers],a.writes)
  }
  const ranked = []
  for (let i=0;i<64;i++) for (const family of families.values()) if (family[i]) ranked.push(family[i])
  return {tests:ranked.slice(0,192),omitted:skipped.size+Math.max(0,ranked.length-192)}
}
