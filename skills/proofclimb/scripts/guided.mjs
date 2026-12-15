// Generate small contrasts from the declared business cycles and feed new
// observed transition features back into the next round. No variant is loaded.
import { digest, need } from './progress.mjs'
import { checked, transition } from './transitions.mjs'
import { selectChecks } from './selection.mjs'

function search(policy,pilot,app,{budget,limit,features}) {
  const {facts,readers} = pilot
  const {motifs=[],transfers=[]} = policy.explore
  const clocks = pilot.clocks.filter(c=>c.field===pilot.clocks[0].field).sort((a,b)=>a.amount-b.amount)
  const fast = clocks[0]?.action, slow = clocks.at(-1)?.action
  const time = fast ? [slow,fast] : []
  const fields = Object.keys(policy.checks)
  const initial = checked(app.initial())
  const cache = new Map(), periods = new Map()
  const measured = [], mutations = [], seen = new Set(), observed = new Set()
  let spent = 0, saturated = false, bytes = 0, dropped = 0
  function walk(seq) {
    let state = initial
    const trail = [], path = []
    for (const action of seq) {
      path.push(action)
      const key = JSON.stringify(path)
      if (!cache.has(key)) {
        if (spent>=budget || saturated) return null
        const {next,diff,changes,observations} = transition(app,state,action,fields)
        spent++
        const extra = features ? features({before:structuredClone(state),action,after:structuredClone(next.state),effect:structuredClone(next.effect)}) : []
        need(Array.isArray(extra) && extra.length<=16 &&
          [...extra].every(k=>typeof k==='string' && k.trim() && k.length<=128),'Return up to 16 short feature IDs')
        const marks = [digest([action,diff.writes,diff.grows,diff.shrinks,changes]),
          ...extra.map(k=>digest(['custom',k]))]
        bytes+=Buffer.byteLength(key)+Buffer.byteLength(JSON.stringify(next))
        if (bytes>16777216) { saturated=true; return null }
        cache.set(key,{next:next.state,marks,pin:digest([next,observations,marks])})
      }
      const node = cache.get(key)
      trail.push(node.marks)
      state = node.next
    }
    return {state,trail}
  }
  const selectors = facts.filter(f=>!f.enabledAfter?.length && f.writes.length===1 &&
    !pilot.clocks.some(c=>c.action===f.action)).slice(0,8)
  // Learn short rotations on a single coordinate, including cycles longer than
  // a toggle. Do not equate these projections with full application states.
  for (const {action,writes:[field]} of selectors) {
    for (let n=1;n<=6;n++) {
      const node = walk(Array(n).fill(action))
      if (!node || !Object.hasOwn(initial,field) || !Object.hasOwn(node.state,field)) break
      if (digest(node.state[field])===digest(initial[field])) {
        if (n>1) periods.set(action,n)
        break
      }
    }
  }
  const axes = [...periods.keys()]
  const picks = readers.slice(0,3)
  const buckets = new Map()
  function add(rule,prefix,steps) {
    if (!prefix.length || !steps.length || prefix.length>32 || steps.length>32 ||
        [...prefix,...steps].some(a=>!policy.explore.actions.includes(a))) return
    const id = digest([prefix,steps])
    if (seen.has(id)) return
    seen.add(id)
    const bucket = buckets.get(rule) ?? []
    if (bucket.length>=32) { dropped++; return }
    bucket.push({rule,prefix,steps,fields:[]})
    buckets.set(rule,bucket)
  }
  for (const m of motifs.slice(0,16)) {
    const {setup,cycle,finish=[],undo=[],handoff=[],reset=[]} = m
    const done = [...setup,...cycle,...finish]
    const owner = [...setup,...cycle,...handoff].find(a=>periods.has(a))
    const subject = setup.find(a=>!axes.includes(a))
    const clock = m.delays?.[0] ?? fast
    const views = m.readers?.length ? m.readers.slice(0,3) : picks
    const head = [...setup,...cycle]
    // Distinguish a second operation by the same party from a shared record.
    if (owner) {
      if (setup.includes(owner) && cycle.includes(owner))
        add('alternate-origin',[owner,...setup],[...cycle,...finish,...views])
      add('repeat-owner',done,[owner,...done,...views])
      add('rotate-again',head,[...Array(periods.get(owner)-1).fill(owner),...cycle,...finish])
    }
    add('two-rounds',done,done)
    add('undo-after-close',done,[...undo,...finish,...views])
    add('reenter',head,[...reset,...cycle,...finish])
    if (clock) {
      // Retries after repeated completion can overwrite an earlier recipient.
      if (cycle.length>1 && finish.length && setup.includes(cycle.at(-1))) {
        const round = [...cycle,clock,...finish]
        add('successive-receipts',[...setup,...round],[...reset,...round,...reset,...round,...views])
      }
      add('delayed-handoff',[...setup,clock,...handoff],[...cycle,...finish,...views])
      add('late-reset',head,[...time,...reset,...finish,...views])
    }
    // Progress on another axis can block a decision while the local item
    // remains eligible. Test both re-entering and switching the actor.
    if (time.length && subject) for (const other of axes) {
      if (other===owner) continue
      const common = [subject,other]
      add('sibling-guard',[...common,...setup],[...time,...cycle,...views])
      if (owner && setup.includes(owner)) add('sibling-claim',[...common,owner,...setup,...time],[...cycle,...finish,...views])
      add('sibling-clock',[...common,...time,...setup],[...cycle,...finish,...views])
    }
  }
  // A write that becomes possible only after a selector changed can have
  // independent per-party and per-version history.
  if (fast) for (const f of facts) {
    const path = f.enabledAfter
    const axis = path?.find(t=>periods.has(t))
    if (!axis || !path.length || !f.writes.length) continue
    const a = f.action, ready = [...path,a]
    const create = path.find(t=>!periods.has(t))
    const reverse = facts.find(r=>r.shrinks.some(k=>f.writes.includes(k)) && r.enabledAfter?.includes(create))
    const terminal = [...new Set(motifs.flatMap(m=>m.finish ?? []))].slice(0,4)
    add('renew-cut',[...ready,fast,a],[...picks,slow,...terminal])
    add('lone-expiry',ready,[...time,...terminal,...picks])
    if (create && reverse && !motifs.some(m=>m.undo?.includes(a)))
      add('suspended-age',[...ready,create],[slow,reverse.action,...picks,...terminal])
    const twice = [...ready,axis,a]
    for (const end of terminal) {
      add('renew-first',twice,[fast,...Array(periods.get(axis)-1).fill(axis),a,end,...picks])
      add('rotated-finish',[...ready,axis,a,end],[axis,...ready,axis,a,end])
    }
    for (const {transfer} of transfers.slice(0,4))
      add('identity-cut',[...ready,transfer],[fast,axis,a,...picks])
  }
  function consider(item,extend) {
    const {rule,prefix,steps} = item, seq = prefix.concat(steps)
    if (measured.length>=128) { dropped++; return }
    const result = walk(seq)
    if (!result) { dropped++; return }
    const marks = new Set(result.trail.flat())
    const novel = [...marks].some(k=>!observed.has(k))
    for (const k of marks) observed.add(k)
    marks.add('family:'+rule)
    const id = 'probe-'+measured.length
    measured.push({id,item,cost:seq.length,covers:[...marks]})
    if (extend && novel) {
      // Follow a novel edge on both sides of a restart and with an extra delay.
      const at = Math.min(seq.length-1,prefix.length+1)
      if (at!==prefix.length) add('move-cut',seq.slice(0,at),seq.slice(at))
      if (fast) add('advance-cut',prefix,[fast,...steps])
    }
  }
  const primary = [...buckets.values()]
  for (let i=0;i<32;i++) for (const group of primary) if (group[i]) consider(group[i],true)
  for (const rule of ['move-cut','advance-cut']) for (const item of buckets.get(rule) ?? []) mutations.push(item)
  for (const item of mutations) consider(item,false)
  const matrix = measured.map(({item,...row})=>row)
  const selection = matrix.length ? selectChecks(matrix,{limit}) : {selected:[],missing:[],goals:0}
  const byId = new Map(measured.map(x=>[x.id,x.item]))
  const tests = selection.selected.map(id=>byId.get(id))
  const featuresByProbe = selection.selected.map(id=>matrix.find(row=>row.id===id).covers.filter(k=>!k.startsWith('family:')))
  return {tests,featuresByProbe,transitions:spent,executions:2,periods:[...periods],features:observed.size,
    pending:selection.missing.length,truncated:saturated || dropped>0,omitted:seen.size-tests.length,
    pin:digest([matrix,[...cache.values()].map(v=>v.pin)])}
}

export function guide(policy,pilot,app,options) {
  need(pilot && app && options && Object.getPrototypeOf(options)===Object.prototype &&
    Reflect.ownKeys(options).every(k=>['budget','limit','features'].includes(k)),
    'Use a trusted model and known guidance options')
  const {budget=512,limit=20,features} = options
  need(Number.isSafeInteger(budget) && budget>=1 && budget<=4096 && Number.isSafeInteger(limit) &&
    limit>=1 && limit<=64 && (features===undefined || typeof features==='function'),
    'Use a budget of 1 to 4096, a limit of 1 to 64 and optional synchronous features')
  const run = ()=>search(policy,pilot,app,{budget,limit,features})
  const report = run()
  need(digest(report)===digest(run()),'Guidance changed during replay')
  return {...report,selectionPin:digest([budget,limit,report])}
}
