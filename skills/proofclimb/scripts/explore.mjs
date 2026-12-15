// Build complete reader groups. Only policy data, never test outcomes, informs selection.
import { workflows } from './workflows.mjs'
import { digest, need } from './progress.mjs'
import { label, shape } from './witness.mjs'

const between = (n, a, b) => Number.isSafeInteger(n) && n >= a && n <= b
const groupKey = (prefix, tail) => JSON.stringify([prefix,tail])
const lanes = ['fresh','resume','rebuild','rollback']

function validate(policy) {
  const option = policy.explore
  const fields = ['seed','actions','transfers','maxPaths','maxActions','retain']
  if (option?.motifs !== undefined) fields.push('motifs')
  if (option?.extend !== undefined) fields.push('extend')
  if (option?.inferred !== undefined) fields.push('inferred')
  shape(option,fields,'exploration settings')
  const {seed,actions,transfers,maxPaths,maxActions,retain} = option
  need(between(seed,0,0xffffffff) && typeof retain === 'boolean','Expected a uint32 seed and a retention flag')
  need(between(maxPaths,1,512) && between(maxActions,1,32768),'Invalid path or action budget')
  need(Array.isArray(actions) && between(actions.length,2,128) && actions.every(label) &&
    new Set(actions).size === actions.length,'Supply 2 to 128 distinct action tokens')
  const vocabulary = new Set(actions)
  const known = a => vocabulary.has(a)
  for (const h of policy.histories) {
    need([...h.prefix,...h.steps,...Object.values(h.alternatives).flat()].every(known),'History outside action vocabulary')
  }
  need(Array.isArray(transfers) && transfers.length <= 12,'Use up to 12 transfer cases')
  const keys = new Set()
  return transfers.map(entry => {
    shape(entry,['setup','transfer','from','to'],'transfer')
    const {setup,transfer,from,to} = entry
    const start = Array.isArray(setup) ? setup : [setup]
    const key = JSON.stringify([start,transfer,from,to])
    need(!keys.has(key) && between(start.length,1,24) && [...start,transfer,from,to].every(known) &&
      new Set([transfer,from,to]).size === 3,'Use distinct transfers and separate former and new reader actions')
    keys.add(key)
    return {start,transfer,from,to}
  })
}

// A stable stream for each history, independent of platform and process RNG.
function stream(seed,id) {
  let x = parseInt(digest([seed,id]).slice(0,8),16)
  return size => {
    x = (Math.imul(x,1664525) + 1013904223) >>> 0
    return Math.floor(x / 4294967296 * size)
  }
}

export function explore(policy, variations) {
  const transfers = validate(policy)
  const {actions,seed,retain,maxActions,maxPaths} = policy.explore
  let baseline
  const {inferred,...original} = policy.explore
  if (inferred !== undefined) {
    shape(inferred,['source','evidence','keep','probes'],'inferred tests')
    const {keep,source,evidence,probes} = inferred
    const pin = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)
    need(pin(source) && pin(evidence) && Array.isArray(probes) && between(probes.length,1,192),
      'Supply fingerprints and 1 to 192 inferred tests')
    const list = a => Array.isArray(a) && between(a.length,1,32) && a.every(t=>actions.includes(t))
    for (const probe of probes) {
      shape(probe,['rule','prefix','steps'],'inferred test')
      need(label(probe.rule) && list(probe.prefix) && list(probe.steps),'Invalid inferred rule or action sequence')
    }
    if (keep !== null) {
      const carry = keep?.prior!==undefined
      shape(keep,['plan','maxPaths','maxActions',...(carry ? ['prior'] : [])],'retained plan')
      if (carry) {
        need(keep.prior && !Object.hasOwn(keep.prior.keep ?? {},'prior'),'Retain at most one prior inference')
        original.inferred = keep.prior
      }
      need(keep.maxPaths<=maxPaths && keep.maxActions<=maxActions,'Preserve the previous budgets')
      baseline = explore({...policy,explore:{...original,maxPaths:keep.maxPaths,maxActions:keep.maxActions}},variations)
      need(pin(keep.plan) && baseline.plan_sha256===keep.plan,'The retained plan changed')
    } else need(original.extend===undefined,'Retain the prior extension when adding inferred probes')
  } else if (policy.explore.extend !== undefined) {
    const {extend,motifs,...prior} = policy.explore
    shape(extend,['maxPaths','maxActions'],'previous exploration limits')
    need(motifs && extend.maxPaths<=maxPaths && extend.maxActions<=maxActions,
      'Supply workflows and keep or increase both limits for an extension')
    baseline = explore({...policy,explore:{...prior,...extend}},variations)
  }
  const readers = lanes.slice(0,policy.rollback ? 4 : 3)
  const paths = [], pool = [], seen = new Set(), covered = new Set()
  const selected = {}, offered = {}
  let observations = 0, spent = 0
  function candidate(history,mutation,prefix,tail,required=false,transfer=null) {
    const key = groupKey(prefix,tail)
    // Even identical mandatory controls keep their own provenance.
    if (seen.has(key) && !required) return
    seen.add(key)
    const full = [...prefix,...tail]
    const features = new Set(['method:'+mutation,'source:'+history+':'+mutation,
      'cut:'+prefix.length,'save:'+prefix.at(-1),'next:'+tail[0],'edge:'+prefix.at(-1)+'>'+tail[0]])
    for (let i=1;i<full.length;i++) features.add('pair:'+full[i-1]+'>'+full[i])
    const row = {history,mutation,prefix,tail,transfer,features,
      cost:readers.length*full.length, checks:readers.length*(tail.length+1)+prefix.length}
    offered[mutation] = (offered[mutation] ?? 0)+1
    if (required) {
      need(fits(row),'Budget cannot fit required controls. Split histories or increase the budget')
      choose(row)
    } else pool.push(row)
  }
  function fits(row) {
    return paths.length+readers.length <= maxPaths && spent+row.cost <= maxActions &&
      observations+row.checks <= 4096
  }
  function choose(row) {
    const {history,mutation,prefix,tail,transfer} = row
    const fixture = 'g'+paths.length/readers.length
    for (const lane of readers) {
      const steps = lane === 'fresh' ? prefix.concat(tail) : tail
      paths.push({id:fixture+'.'+lane,fixture,history,lane,mutation,prefix,steps,transfer})
    }
    spent += row.cost
    observations += row.checks
    for (const tag of row.features) covered.add(tag)
    selected[mutation] = (selected[mutation] ?? 0)+1
  }

  const series = baseline ? [] : policy.histories.map(h => ({h,rows:variations(h)}))
  if (baseline) {
    // Restore the exact previous reader groups in order, including optional probes.
    for (const row of baseline.paths) {
      if (row.lane==='resume') candidate(row.history,row.mutation,row.prefix,row.steps,true,row.transfer)
    }
  } else {
    for (const {h,rows} of series) {
      for (const row of retain ? rows : rows.slice(0,1)) candidate(h.id,row.mutation,h.prefix,row.steps,true)
    }
    // A reversed read can be a mandatory direction of a later transfer.
    for (const {start,transfer,from,to} of transfers) {
      seen.add(groupKey(start,[from,to]))
      seen.add(groupKey(start,[transfer,from,to]))
      seen.add(groupKey([...start,transfer],[from,to]))
    }
    transfers.forEach(({start,transfer,from,to},i) => {
      const name = 'transfer-'+i
      // A contrast without a handoff, then save on each side of the handoff.
      candidate(name,'control',start,[from,to],true,i)
      candidate(name,'before-transfer',start,[transfer,from,to],true,i)
      candidate(name,'after-transfer',[...start,transfer],[from,to],true,i)
      candidate(name,'reverse-read',[...start,transfer],[to,from],false,i)
      candidate(name,'retry-transfer',[...start,transfer],[transfer,to,from],false,i)
      candidate(name,'late-transfer',[...start,from],[transfer,to,from],false,i)
    })

  }
  const requests = new Map()
  workflows(policy.explore,(history,method,prefix,tail)=>{
    if (!requests.has(history)) requests.set(history,[])
    requests.get(history).push({method,key:groupKey(prefix,tail)})
    if (!seen.has(groupKey(prefix,tail))) candidate(history,method,prefix,tail,Boolean(baseline && !inferred))
  })
  for (const {h,rows} of series) {
    const pick = stream(seed,h.id)
    const random = () => actions[pick(actions.length)]
    // Keep the unmodified sequence as a control at alternative cut points.
    const whole = [...h.prefix,...h.steps]
    for (let cut=1;cut<whole.length;cut++) {
      if (cut!==h.prefix.length) candidate(h.id,'shift',whole.slice(0,cut),whole.slice(cut))
    }
    for (const [index,row] of rows.slice(1).entries()) {
      const full = h.prefix.concat(row.steps)
      const cut = 1 + index % (full.length-1)
      candidate(h.id,row.mutation,full.slice(0,cut),full.slice(cut))
    }
    for (let i=0;i<Math.min(64,Math.max(rows.length,16));i++) {
      const full = h.prefix.concat(h.steps.map(random))
      const cut = 1 + pick(full.length-1)
      candidate(h.id,'sample',full.slice(0,cut),full.slice(cut))
    }
  }
  const requiredGroups = paths.length/readers.length
  // Reserve part of a diagnostic plan for existing edits and samples. An explicit pin keeps every prior group.
  // Omitted probes stay visible even when the retained plan consumes the entire budget.
  const inferredTests = []
  if (inferred) {
    const available = new Map(pool.map(row=>[groupKey(row.prefix,row.tail),row]))
    const chosen = new Set()
    const reserve = baseline ? 0 : Math.floor((maxPaths-paths.length)/readers.length/3)
    const remaining = baseline ? 0 : Math.floor((maxActions-spent)/3)
    const actual = new Map(paths.filter(p=>p.lane==='resume').map(p=>[groupKey(p.prefix,p.steps),p.fixture]))
    for (const [i,{rule,prefix,steps}] of inferred.probes.entries()) {
      const key = groupKey(prefix,steps)
      if (!actual.has(key)) {
        const row = available.get(key)
        const cost = readers.length*(prefix.length+steps.length)
        if (rule!=='regression' &&
          (paths.length+(reserve+1)*readers.length>maxPaths || spent+cost+remaining>maxActions)) continue
        if (!row) {
          candidate('infer-'+i,'infer-'+rule,prefix,steps)
          available.set(key,pool.at(-1))
        }
        const test = available.get(key)
        if (fits(test)) {
          choose(test)
          chosen.add(test)
          actual.set(key,paths.at(-1).fixture)
        }
      }
    }
    const rest = pool.filter(row=>!chosen.has(row))
    pool.length = 0
    for (const row of rest) pool.push(row)
  }
  // Greedy marginal coverage per action. Stable order resolves ties.
  while (paths.length+readers.length <= maxPaths) {
    let index = -1, best = -1
    for (let i=0;i<pool.length;i++) {
      const row = pool[i]
      if (!fits(row)) continue
      let gain = 0
      for (const tag of row.features) {
        if (!covered.has(tag)) gain += tag.startsWith('method:') ? 8 : tag.startsWith('edge:') ? 3 : 1
      }
      const score = (1+gain)/row.cost
      if (score>best) { best = score; index = i }
    }
    if (index<0) break
    choose(pool[index])
    pool.splice(index,1)
  }
  if (inferred) {
    const actual = new Map(paths.filter(p=>p.lane==='resume').map(p=>[groupKey(p.prefix,p.steps),p.fixture]))
    // Spend any reserve that was too small for a normal edit on remaining short probes.
    for (const [i,{rule,prefix,steps}] of inferred.probes.entries()) {
      const key = groupKey(prefix,steps)
      if (!seen.has(key)) {
        candidate('infer-'+i,'infer-'+rule,prefix,steps)
        if (fits(pool.at(-1))) {
          choose(pool.pop())
          actual.set(key,paths.at(-1).fixture)
        }
      }
      inferredTests.push({rule,fixture:actual.get(key) ?? null})
    }
  }
  const coverage = []
  if (requests.size) {
    const actual = new Map(paths.filter(p=>p.lane==='resume').map(p=>[groupKey(p.prefix,p.steps),p.fixture]))
    for (const [history,probes] of requests) {
      coverage.push({history,probes:probes.map(({method,key})=>({method,fixture:actual.get(key) ?? null}))})
    }
  }
  return {paths,observations,plan_sha256:digest({format:2,policy,paths}),
    selection:{seed,requiredGroups,...(baseline ? {carriedPaths:baseline.paths.length} : {}),offered,selected,omittedGroups:pool.length,
      actions:spent,maxActions,maxPaths,features:covered.size,...(inferred ? {inferredTests} : {}),...(coverage.length ? {workflows:coverage} : {})}}
}
