#!/usr/bin/env node
// Prepare independent, read-only investigations and reconcile real reviewers' findings.
import { createHash } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { read, plan } from './plan.mjs'
import { graph } from './graph.mjs'

const roles = {
  architect: 'Map the entry points, workspaces, owners and boundaries. Trace a second path independently.',
  data: 'Reconcile current records with snapshots, writers, null states and historical attribution.',
  logic: 'Recover conditional rules and exceptions. Compare existing behavior with the requested policy.',
  lifecycle: 'Exercise transitions, retries, reversals and delayed effects. Include an unchanged actor.',
  dependency: 'Find disconnected readers, reports, client contracts and integration effects.',
  qa: 'Build a counterexample, controls and an independent oracle. Record a reproducible failure.',
  reviewer: 'Try to disprove the proposed simplification. Find missing cases and cite contrary evidence.',
  planner: 'Sequence the verified findings into scoped tasks, guard conditions, costs and recovery.',
  implementer: 'Apply only the accepted write set once authorized and preflighted.',
  verifier: 'Replay the original and candidate independently and inspect state, outputs and recovery.'
}
const hash = data => createHash('sha256').update(Buffer.isBuffer(data) ? data : JSON.stringify(data)).digest('hex')
const label = s => typeof s === 'string' && s.length > 0 && s.trim() === s
const list = x => Array.isArray(x) && x.length && x.every(label) && new Set(x).size === x.length
const exists = (dir,name) => !!lstatSync(join(dir,name), {throwIfNoEntry:false})
const json = (dir,name) => JSON.parse(read(dir,name).toString('utf8').replace(/^\uFEFF/,''))
const optional = (dir,name) => exists(dir,name) ? json(dir,name) : undefined
function need(ok,reason) { if (!ok) throw new Error(reason) }
function evidence(dir,paths) {
  need(list(paths),'Provide at least one sanitized evidence path')
  return paths.map(path => hash(read(dir,path)))
}
const matches = (saved,current) => Array.isArray(saved) && saved.length === current.length &&
  current.every((digest,i)=>digest === saved[i])

export function pinReviews(dir,kind) {
  need(['findings','rulings'].includes(kind),'Use --pin findings or --pin rulings')
  const input = json(dir,kind+'.json')
  need(Array.isArray(input),'Expected a review or ruling array')
  for (const row of kind === 'findings' ? input.flatMap(x=>x.findings) : input) {
    const hashes = evidence(dir,row.evidence)
    need(row.hashes === undefined || matches(row.hashes,hashes),'Cited evidence changed. Collect a new review.')
    row.hashes = hashes
  }
  return input
}

function configure(dir) {
  need(lstatSync(dir).isDirectory(),'Expected a private run directory')
  const config = optional(dir,'coordination.json') ?? {}
  need(config && typeof config === 'object' && !Array.isArray(config) &&
    Object.keys(config).every(k => ['roles','objective','requireReview','parallelism','minutesPerTask','contextPerTask'].includes(k)),
    'Invalid coordination settings')
  for (const k of ['parallelism','minutesPerTask','contextPerTask']) if (config[k] !== undefined)
    need(Number.isSafeInteger(config[k]) && config[k]>0,'Use positive planning estimates')
  need(config.requireReview === undefined || typeof config.requireReview === 'boolean','requireReview must be a boolean')
  const map = json(dir,'graph.json')
  const objective = config.objective ?? optional(dir,'plan.json')?.objective
  need(label(objective) && /^[a-f0-9]{64}$/.test(map.revision) && Array.isArray(map.nodes) && Array.isArray(map.edges) &&
    Array.isArray(map.rules) && map.hashes && typeof map.hashes === 'object','Provide an objective plus the saved graph')
  const data = map.nodes.some(n => ['field','table'].includes(n.kind))
  const stateful = map.nodes.some(n => n.kind === 'effect') || map.edges.some(e => e.kind === 'write') || exists(dir,'coverage.json')
  const dependencies = map.nodes.filter(n => n.kind === 'file').length > 1
  const selected = config.roles ?? ['architect', ...(data ? ['data'] : []), ...(map.rules.length ? ['logic'] : []),
    ...(stateful ? ['lifecycle'] : []), ...(dependencies ? ['dependency'] : []), 'qa','reviewer']
  need(list(selected) && selected.length >= 2 && selected.every(r=>Object.keys(roles).slice(0,7).includes(r)),
    'Use at least two distinct investigation roles')
  const basis = hash([objective,map,selected,optional(dir,'coverage.json')])
  return { map, objective, selected, basis, config }
}

function assignments({map,objective,selected,basis}) {
  return selected.map(id => ({id,role:id,state:'assigned',task:map.focus,brief:roles[id],objective,
    revision:map.revision,basis, constraints:'Independent read-only review. Use sanitized fixtures. Name your evidence, open questions and confidence. No project edits or external sharing.'}))
}

export function team(dir, brief) {
  const settings = configure(dir)
  const {selected,basis,map,config,objective} = settings
  const agents = assignments(settings)
  if (brief !== undefined) {
    need(selected.includes(brief), 'Choose an assigned investigation role')
    return agents.find(a => a.id === brief)
  }
  const reviews = optional(dir,'findings.json') ?? []
  const rulings = optional(dir,'rulings.json') ?? []
  const assigned = new Set(), people = new Set(), claims = new Map(), conflicts = [], resolved = [], open = []
  need(Array.isArray(reviews) && Array.isArray(rulings), 'Expected review and ruling arrays')
  for (const review of reviews) {
    const { role, reviewer, findings } = review
    need(selected.includes(role) && !assigned.has(role) && label(reviewer) && !people.has(reviewer.toLowerCase()),
      'Use distinct assigned investigators and one response per role')
    assigned.add(role)
    people.add(reviewer.toLowerCase())
    const agent = agents.find(a => a.id === role)
    if (review.basis !== basis) {
      agent.state = 'blocked'
      open.push({claim:role,reason:'Stale investigation. Repeat on the current graph and objective.'})
      continue
    }
    need(Array.isArray(findings) && findings.length && new Set(findings.map(x=>x.claim)).size === findings.length,
      'Each response needs distinct findings')
    for (const f of findings) {
      need(label(f.claim) && (label(f.value) || typeof f.value === 'boolean' || Number.isFinite(f.value) || f.value === null),
        'Use a claim identifier and an observed value or null')
      need(['confirmed','conditional','exception','historical','hypothesis','unknown'].includes(f.status),'Identify the kind of finding')
      const hashes = evidence(dir,f.evidence)
      if (!matches(f.hashes,hashes)) {
        agent.state = 'blocked'
        open.push({claim:f.claim,reason:'Missing or changed evidence digest for ' + reviewer + '. Verify and pin the review.'})
        continue
      }
      if (f.value === null || ['unknown','hypothesis'].includes(f.status))
        open.push({ claim:f.claim,reason:'Unverified finding by ' + reviewer })
      if (!claims.has(f.claim)) claims.set(f.claim,[])
      claims.get(f.claim).push({ role,reviewer,value:f.value,status:f.status,evidence:f.evidence,hashes })
    }
    if (agent.state !== 'blocked') agent.state = 'reviewed'
  }
  const dispositions = new Map()
  for (const r of rulings) {
    need(label(r.claim) && !dispositions.has(r.claim) && label(r.reason) && label(r.basis), 'Use one reasoned ruling per conflict')
    dispositions.set(r.claim,r)
  }
  const rules = []
  for (const [claim,rows] of claims) {
    rules.push({ claim, observations:rows })
    const verified = rows.filter(r=>r.value !== null && !['unknown','hypothesis'].includes(r.status))
    const values = [...new Set(verified.map(r=>r.value))]
    if (values.length < 2) continue
    const item = { claim, reviewers:verified.map(r=>r.reviewer), values, basis:hash([basis,claim,rows]),
      reason:'Different observations. Reproduce on the same fixture and decide the intended rule.' }
    const ruling = dispositions.get(claim)
    if (ruling?.basis === item.basis) {
      const hashes = evidence(dir,ruling.evidence)
      need(label(ruling.reason) && ruling.value !== null && values.includes(ruling.value),'Recheck the agreed result')
      if (matches(ruling.hashes,hashes)) resolved.push({ ...ruling,hashes })
      else conflicts.push({...item,reason:'Missing or changed ruling evidence. Reproduce and pin the ruling.'})
    } else conflicts.push(item)
  }
  const missing = selected.filter(role=>!assigned.has(role))
  const ready = !missing.length && !conflicts.length && !open.length
  for (const id of ['planner','implementer','verifier']) agents.push({id,role:id,
    task:id === 'planner' ? 'Review plan' : id === 'implementer' ? 'Authorized change' : 'Independent replay',
    state:ready && id === 'planner' ? 'assigned' : 'waiting',brief:roles[id]})
  return { decision: ready ? 'reviewed' : 'pending', revision:map.revision, basis, objective, agents, rules, conflicts,
    missing, open, resolved, required:config.requireReview === true,
    note:'Assignments are briefs for the host. Only supplied independent reviews are marked reviewed. Verify identity and interpretation separately.' }
}

function estimate(task,map,config,lead) {
  const files = task.writes
  const impact = map.edges.filter(e => files.includes(e.from.slice(5)) || files.includes(e.to.slice(5))).length
  const high = impact >= 5 || files.some(p => /migration|schema|polic|payment|billing|permiss|queue|role/i.test(p))
  const risk = high || lead ? 'high' : files.length || impact ? 'medium' : 'low'
  const units = risk === 'high' ? 3 : risk === 'medium' ? 2 : 1
  return {id:task.id, risk, files, linkedEdges:impact, after:task.after,
    tools:task.kind === 'discover' ? ['graph','links','coverage','runtime'] :
      task.kind === 'verify' ? ['lab','run','report'] : ['ready','diff','packet'],
    checks:[task.accept, ...(risk === 'high' ? ['Exercise an unchanged control and delayed effects'] : [])],
    recovery:task.kind === 'implement' ? 'Retain scoped originals. Restore only verified changes and replay controls.' : 'Repeat using fresh isolated evidence.',
    costUnits:units, ...(config.minutesPerTask ? {estimatedMinutes:units*config.minutesPerTask} : {}),
    ...(config.contextPerTask ? {estimatedTokens:units*config.contextPerTask} : {}) }
}

// Propose an updated DAG. Existing evidence and basis values stay intact so invalidated work is visible.
export function adapt(root,dir) {
  const {map,config} = configure(dir)
  const investigation = team(dir)
  const current = graph(root,map.focus,map.requestedFields ?? [])
  const changed = [...new Set([...Object.keys(map.hashes),...Object.keys(current.hashes)])]
    .filter(p=>map.hashes[p]!==current.hashes[p])
  const board = plan(dir)
  const draft = json(dir,'tasks.json')
  const leads = new Map()
  function add(reason,paths=[]) {
    const id = 'inspect-' + hash([reason,paths]).slice(0,12)
    leads.set(id,{id,reason,paths})
  }
  if (current.revision !== map.revision || changed.length)
    add('Rebuild the graph and recheck changed sources or newly connected consumers.',changed)
  const runtime = optional(dir,'runtime.json')
  if (runtime) {
    if (runtime.revision !== current.revision) add('Repeat the runtime capture on the current graph.')
    else {
      for (const e of runtime.unexpected ?? []) add('Trace unexpected ' + e.kind + ' on ' + e.target + ' in ' + e.source,[e.source])
      if (runtime.decision !== 'covered' && !runtime.unexpected?.length || runtime.unresolved?.length)
        add('Resolve missing or unfinished runtime observations.')
    }
  }
  const memory = optional(dir,'memory.json')
  if (memory && memory.decision !== 'current' && !memory.stale?.length)
    add('Refresh unavailable project records before relying on them.')
  for (const n of memory?.stale ?? []) add('Revalidate project record ' + n.id + ' and its consumers.',n.sources)
  const lab = optional(dir,'lab.json')
  if (lab && lab.decision !== 'pass') add('Replay the failing scenario, surviving mutation or blocked experiment.')
  const relationships = optional(dir,'relationships.json')
  if (relationships && (relationships.decision !== 'covered' || relationships.covered !== relationships.required ||
      relationships.questions?.length || relationships.outstanding?.length || relationships.gaps?.length))
    add('Resolve relationship gaps, unreviewed consumers and open policy questions.')
  for (const c of [...investigation.conflicts,...investigation.open]) add(c.claim + ' · ' + c.reason)
  if (investigation.required && investigation.missing.length) add('Collect required reviews: ' + investigation.missing.join(', '))
  const affected = new Set()
  const original = [...draft.tasks]
  for (const lead of leads.values()) {
    if (!draft.tasks.some(t => t.id===lead.id)) draft.tasks.push({ id:lead.id,kind:'discover',accept:lead.reason })
    const connected = new Set(lead.paths.map(p=>'file:' + p))
    const dependents = new Map()
    const targets = new Set()
    const edges = [...map.edges,...current.edges]
    for (const {from,to,kind} of edges) {
      if (connected.has(from) && ['write','schema'].includes(kind)) targets.add(to)
      if (!dependents.has(to)) dependents.set(to,[])
      dependents.get(to).push(from)
    }
    // Independently scheduled readers often share a column but no imports.
    // Include possible SQL aliases and unqualified reads conservatively.
    const columns = new Set([...targets].filter(t=>t.startsWith('field:')).map(t=>t.slice(6).split('.').at(-1)))
    for (const to of targets) connected.add(to)
    for (const {to} of edges) if (to.startsWith('field:') && columns.has(to.slice(6).split('.').at(-1))) connected.add(to)
    for (const node of connected) for (const p of dependents.get(node) ?? []) connected.add(p)
    const changes = original.filter(t=>t.kind==='implement')
    const linked = changes.filter(t=>!t.writes?.length || t.writes.some(path=>connected.has('file:' + path)))
    for (const task of linked.length ? linked : changes) {
      task.after = [...new Set([...(task.after ?? []),lead.id])]
      affected.add(task.id)
    }
  }
  for (const task of board.tasks) if (task.after.some(id=>affected.has(id))) affected.add(task.id)
  const priorities = board.tasks.map(t=>estimate(t,current,config,affected.has(t.id)))
  const width = config.parallelism ?? 3
  const batches = []
  for (const batch of board.batches) {
    const ids = batch.filter(id=>!affected.has(id))
    for(let i=0;i<ids.length;i+=width) batches.push(ids.slice(i,i+width))
  }
  const suggested = [...leads.values()]
  return { decision: suggested.length ? 'pending' : 'aligned', changed, affected:[...affected], leads:suggested,
    priorities, batches, draft, note:'Review the proposed task input before applying it. Refresh the source of each gap. A plan does not execute work.' }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [command,dir,option,role] = process.argv.slice(2)
    need(command === 'adapt' ? process.argv.length === 5 || process.argv.length === 6 && role === '--tasks' : command === 'team' && (process.argv.length === 4 ||
      process.argv.length === 6 && ['--brief','--pin'].includes(option)),'Usage: team RUN [--brief ROLE | --pin findings|rulings] | adapt ROOT RUN')
    const result = command === 'adapt' ? adapt(resolve(dir),resolve(option)) :
      option === '--pin' ? pinReviews(resolve(dir),role) : team(resolve(dir),role)
    console.log(JSON.stringify(command === 'adapt' && role === '--tasks' ? result.draft : result,null,2))
    if (result.decision === 'pending') process.exitCode = 2
  } catch (error) {
    console.log(JSON.stringify({decision:'pending',reason:error.message}))
    process.exitCode = 2
  }
}
