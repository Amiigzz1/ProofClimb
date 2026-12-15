// Plan and compare JSON evidence. Only explicit calls to capture() or reproduce() run adapters.
import { isDeepStrictEqual as equal } from 'node:util'
import { pathToFileURL } from 'node:url'
import { digest, need } from './progress.mjs'
import { label, readObservations, shape } from './witness.mjs'
import { explore } from './explore.mjs'
import { sourceSnapshot } from './run.mjs'

const record = x => x !== null && typeof x === 'object' && !Array.isArray(x)
const fingerprint = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const tokens = (x, min, max) => Array.isArray(x) && x.length >= min && x.length <= max && x.every(label)
const metadata = ['actor','execution','revision','environment','suite']
const roles = ['preserve','exception','change','joint']
const scope = 'Declared files, histories and supplied observations only. Confirm who ran each check and how inputs were obtained.'

// Avoid silently dropping fields or turning a failed read (undefined, NaN) into null.
function jsonCopy(value) {
  const text = JSON.stringify(value)
  need(text && text.length <= 1024 * 1024,'Use bounded JSON observations')
  const copy = JSON.parse(text)
  need(equal(value,copy),'Use plain lossless JSON values')
  return copy
}

function variations({steps,alternatives}) {
  const results = new Map()
  function add(mutation, values) {
    const key = JSON.stringify(values)
    if (!results.has(key)) results.set(key,{mutation,steps:values})
  }
  add('original',steps)
  for (const [i,action] of steps.entries()) {
    const head = steps.slice(0,i)
    const tail = steps.slice(i+1)
    add('omit',[...head,...tail])
    add('repeat',[...head,action,action,...tail])
    if (tail.length) add('late-retry',[...steps,action])
    if (tail.length) add('swap',[...head,tail[0],action,...tail.slice(1)])
    if (Object.hasOwn(alternatives,action)) {
      for (const other of alternatives[action]) {
        add('replace',[...head,other,...tail])
        add('follow-up',[...head,action,other,...tail])
      }
    }
  }
  return [...results.values()]
}

export function generate(input) {
  const policy = jsonCopy(input)
  shape(policy,['version','files','checks','histories','rollback',...(policy?.version===2 ? ['explore'] : [])],'continuity policy')
  const {version,files,checks,histories,rollback} = policy
  need([1,2].includes(version) && typeof rollback === 'boolean','Expected version 1 or 2 and a rollback flag')
  need(Array.isArray(files) && files.length && files.length <= 256 && new Set(files).size === files.length &&
    files.every(p => typeof p === 'string' && p.length <= 512 && !/[\\:\x00-\x1f]/.test(p) &&
      p.split('/').every(part => part.trim() === part && part && part !== '..' && part !== '.')),'Expected unique relative file paths')
  need(record(checks) && Object.keys(checks).length <= 48 &&
    Object.entries(checks).every(([key,kind]) => label(key) && roles.includes(kind)) &&
    roles.every(kind => Object.values(checks).includes(kind)),'Declare preservation, exception, change and joint checks')
  need(Array.isArray(histories) && histories.length && histories.length <= 24,'Expected 1 to 24 histories')
  const ids = new Set()
  const paths = []
  let observations = 0
  for (const history of histories) {
    shape(history,['id','prefix','steps','alternatives'],'history')
    const {id,prefix,steps,alternatives} = history
    need(label(id) && !ids.has(id) && tokens(prefix,1,32) && tokens(steps,2,24),'Invalid or repeated history')
    ids.add(id)
    need(record(alternatives) && Object.entries(alternatives).every(([key,values]) =>
      steps.includes(key) && tokens(values,1,6) && !values.includes(key) &&
      new Set(values).size === values.length),'Use distinct alternatives for known steps')
    if (version===2) continue
    for (const [index,variation] of variations(history).entries()) {
      const lanes = ['fresh','resume','rebuild']
      if (rollback) lanes.push('rollback')
      for (const lane of lanes) {
        const steps = lane === 'fresh' ? [...prefix,...variation.steps] : variation.steps
        paths.push({id:id+'.'+index+'.'+lane,history:id,lane,mutation:variation.mutation,prefix,steps})
        observations += steps.length+1
        need(paths.length <= 512 && observations <= 4096,'Split the policy into smaller studies')
      }
    }
  }
  if (version===2) return explore(policy,variations)
  return {plan_sha256:digest({format:1,policy,paths}),paths,observations}
}

// Keep native and helper receipts within the same reader limits.
function representable(value,depth=0) {
  if (typeof value === 'number') {
    need(Number.isFinite(value) && !Object.is(value,-0) &&
      (!Number.isInteger(value) || Number.isSafeInteger(value)),'Use strings for unsafe numeric observations')
  }
  if (value === null || typeof value !== 'object') return
  need(depth < 24,'Use at most 24 nested levels including the receipt')
  for (const child of Object.values(value)) representable(child,depth+1)
}

function validate(policy,plan,report) {
  representable(report)
  shape(report,[...metadata,'plan','fixtures','rows'],'receipt')
  need(label(report.actor) && label(report.execution),'Expected actor and execution IDs')
  need([report.revision,report.environment,report.suite].every(fingerprint),'Expected SHA-256 for revision, suite and environment')
  need(report.plan === plan.plan_sha256,'Receipt belongs to a different plan')
  const fixtures = fixtureList(plan)
  shape(report.fixtures,fixtures.map(h => h.id),'fixture digests')
  if (policy.version===2) {
    const inputs = new Map()
    for (const {id,prefix} of fixtures) {
      const key = JSON.stringify(prefix)
      need(!inputs.has(key) || inputs.get(key)===report.fixtures[id],'Inconsistent fixture digests for the same prefix')
      inputs.set(key,report.fixtures[id])
    }
  }
  need(Object.values(report.fixtures).every(fingerprint),'Expected snapshot and event digests')
  shape(report.rows,plan.paths.map(p => p.id),'path evidence')
  const fields = Object.keys(policy.checks)
  for (const path of plan.paths) {
    const rows = report.rows[path.id]
    need(Array.isArray(rows) && rows.length === path.steps.length+1,'Missing or surplus checkpoints')
    for (const row of rows) shape(row,fields,'checkpoint observations')
  }
}

function fixtureList(plan) {
  const fixtures = new Map()
  for (const path of plan.paths) {
    if (path.lane !== 'resume') continue
    const id = path.fixture ?? path.history
    if (!fixtures.has(id)) fixtures.set(id,{id,prefix:path.prefix})
  }
  return [...fixtures.values()]
}

function advance(app,state,action) {
  const next = app.step(state,action)
  shape(next,['state','effect'],'transition')
  return next
}

function write(app,prefix) {
  let state = app.initial()
  for (const action of prefix) state = advance(app,state,action).state
  return state
}

function fixture(legacy,prefix) {
  const state = write(legacy,prefix)
  const snapshot = jsonCopy(legacy.snapshot(jsonCopy(state)))
  const events = jsonCopy(legacy.log(jsonCopy(state)))
  need(snapshot !== null && Array.isArray(events) && events.length,'Supply an old snapshot with its nonempty log')
  return {snapshot,events}
}

function rowBudget() {
  let remaining = 1024 * 1024
  return row => {
    remaining -= Buffer.byteLength(JSON.stringify(row))
    need(remaining >= 0,'Split receipts over 1 MiB')
    return row
  }
}

function trace(path,legacy,subject,saved,rollbackDigests,account=rowBudget()) {
  let state
  if (path.lane === 'fresh') state = subject.initial()
  else if (path.lane === 'resume') state = subject.resume(jsonCopy(saved.snapshot))
  else if (path.lane === 'rebuild') state = subject.rebuild(jsonCopy(saved.events))
  else {
    const current = write(subject,path.prefix)
    const snapshot = jsonCopy(subject.snapshot(jsonCopy(current)))
    if (rollbackDigests) rollbackDigests.push(digest(snapshot))
    state = legacy.resume(snapshot)
  }
  const app = path.lane === 'rollback' ? legacy : subject
  const observe = effect => account(jsonCopy(app.observe(jsonCopy(state),jsonCopy(effect))))
  const rows = [observe(null)]
  for (const action of path.steps) {
    const next = advance(app,state,action)
    state = next.state
    rows.push(observe(next.effect))
  }
  return rows
}

// Adapters are synchronous and trusted. Each reader opens a detached copy.
export function capture(policy,meta,legacy,subject) {
  const plan = generate(policy)
  shape(meta,metadata,'receipt metadata')
  const fixtures = {}, rows = {}, account = rowBudget()
  const saved = new Map(), prefixes = new Map()
  for (const {id,prefix} of fixtureList(plan)) {
    const key = policy.version===2 ? JSON.stringify(prefix) : id
    if (!prefixes.has(key)) prefixes.set(key,fixture(legacy,prefix))
    const value = prefixes.get(key)
    saved.set(id,value)
    fixtures[id] = digest(value)
  }
  for (const path of plan.paths) {
    rows[path.id] = trace(path,legacy,subject,saved.get(path.fixture ?? path.history),null,account)
  }
  const result = {...meta,plan:plan.plan_sha256,fixtures,rows}
  validate(policy,plan,result)
  need(Buffer.byteLength(JSON.stringify(result)) <= 1024 * 1024,'Split receipts over 1 MiB')
  return result
}

function consistent(policy,plan,reports) {
  for (const report of reports) {
    validate(policy,plan,report)
    const first = reports[0]
    need(first.suite === report.suite && first.environment === report.environment &&
      equal(first.fixtures,report.fixtures),'Suite, environment or legacy fixture drift')
  }
  need(new Set(reports.map(r => r.execution)).size === reports.length,'Use separate execution IDs')
}

// Compare both declared readers with the no-transfer control in the reference.
// Equal rows cannot demonstrate a handoff. Different rows still require business review.
function readerContrasts(policy,plan,expected) {
  return policy.explore.transfers.map((entry,transfer) => {
    const rows = plan.paths.filter(p=>p.transfer===transfer)
    const affected = [], shared = new Set()
    for (const control of rows.filter(p=>p.mutation==='control')) {
      for (const path of rows.filter(p=>p.lane===control.lane &&
          ['before-transfer','after-transfer'].includes(p.mutation))) {
        for (const [index,reader] of ['from','to'].entries()) {
          const a = expected.rows[control.id].at(index-2)
          const b = expected.rows[path.id].at(index-2)
          const otherA = expected.rows[control.id].at(-1-index)
          const otherB = expected.rows[path.id].at(-1-index)
          const fields = Object.keys(policy.checks).filter(k=>{
            if (equal(a[k],b[k])) return false
            if (!equal(a[k],otherA[k]) || !equal(b[k],otherB[k])) return true
            shared.add(k)
            return false
          })
          if (fields.length) affected.push({id:path.id,reader,action:entry[reader],fields})
        }
      }
    }
    return {transfer,affected,shared:[...shared],unobserved:['from','to'].filter(k=>!affected.some(x=>x.reader===k))}
  })
}

function lock(policyFile,beforeFile,expectedFile) {
  const inputs = [policyFile,beforeFile,expectedFile].map(file => readObservations(file,24))
  const [policy,before,expected] = inputs.map(x => x.data)
  const plan = generate(policy)
  consistent(policy,plan,[before,expected])
  const witnessed = new Set()
  for (const path of plan.paths) {
    const baseline = before.rows[path.id]
    for (const [i,row] of expected.rows[path.id].entries()) {
      for (const [field,kind] of Object.entries(policy.checks)) {
        if (equal(baseline[i][field],row[field])) continue
        need(kind === 'change' || kind === 'joint','The reference changes a preserved behavior or exception')
        if (path.mutation === 'original' && path.lane !== 'rollback') witnessed.add(field)
      }
    }
  }
  for (const [field,kind] of Object.entries(policy.checks)) {
    if (kind === 'change' || kind === 'joint') need(witnessed.has(field),'Missing original change witness for '+field)
  }
  const lock_sha256 = digest([plan.plan_sha256,...inputs.map(x => x.source_sha256)])
  return {policy,before,expected,plan,lock_sha256}
}

function challenge({policy,before,expected,plan,lock_sha256},{data:variant,source_sha256}) {
  consistent(policy,plan,[before,expected,variant])
  need(![before.revision,expected.revision].includes(variant.revision),'Use a separate faulty revision')
  const transfers = []
  let witness = null, exposedPaths = 0
  for (const {id,lane,prefix,steps,mutation,transfer} of plan.paths) {
    const step = expected.rows[id].findIndex((row,i) => !equal(row,variant.rows[id][i]))
    if (step < 0) continue
    exposedPaths++
    const actions = steps.slice(0,step)
    const length = (lane === 'fresh' ? 0 : prefix.length) + actions.length
    const fields = Object.keys(policy.checks).filter(key =>
      !equal(expected.rows[id][step][key],variant.rows[id][step][key]))
    if (transfer != null) transfers.push({id,transfer,mutation,lane,step,fields})
    if (witness && witness.length <= length) continue
    witness = {id,lane,mutation,step,fields,length,prefix:lane === 'fresh' ? [] : prefix,actions}
  }
  return {decision:witness ? 'exposed' : 'survived',scope,lock_sha256,source_sha256,
    revision:variant.revision,exposedPaths,witness,...(policy.version===2 ? {transfers} : {})}
}

// Each subset keeps the write/read boundary and order. An opening failure has no reader action.
function* subsets(values,n,start=0,prefix=[]) {
  if (!n) { yield prefix; return }
  // The earliest equal token admits every suffix a later copy could produce.
  const used = new Set()
  for (let i=start;i<=values.length-n;i++) {
    if (used.has(values[i])) continue
    used.add(values[i])
    yield* subsets(values,n-1,i+1,[...prefix,values[i]])
  }
}

function* smaller({prefix,actions,length}) {
  const final = actions.slice(-1)
  for (let size=(prefix.length ? 1 : 0)+final.length;size<length;size++) {
    for (let n=prefix.length ? 1 : 0;n<=Math.min(prefix.length,size-final.length);n++) {
      const count = size-n-final.length
      if (count>actions.length-final.length) continue
      for (const p of subsets(prefix,n)) {
        for (const a of subsets(actions.slice(0,-1),count)) yield {prefix:p,actions:[...a,...final]}
      }
    }
  }
}

// Trusted JS API only. Reproduce the shortest recorded witness for one isolated faulty revision.
// Never treat an exception, a different mismatch or a missing row as the original failure.
export function reproduce(policyFile,beforeFile,expectedFile,pin,variantFile,adapters,maxTrials=128) {
  const study = lock(policyFile,beforeFile,expectedFile)
  need(study.lock_sha256 === pin,'Pre-edit evidence changed. Check the original lock digest')
  need(Number.isSafeInteger(maxTrials) && maxTrials>=1 && maxTrials<=4096,'Use 1 to 4096 reduction trials')
  const receipt = readObservations(variantFile,24)
  const result = challenge(study,receipt)
  const w = result.witness
  if (!w) return {...result,reproduction:null}
  const {legacy,expected,variant} = adapters
  const {plan,policy} = study
  const path = plan.paths.find(p => p.id===w.id)
  const target = study.expected.rows[w.id].slice(0,w.step+1)
  const faulty = receipt.data.rows[w.id].slice(0,w.step+1)
  const keys = Object.keys(policy.checks)
  function replay({prefix,actions},original=false) {
    const saved = prefix.length ? fixture(legacy,prefix) : undefined
    if (original && saved) need(digest(saved) === study.before.fixtures[path.fixture ?? path.history],'Replay fixture drift')
    const probe = {prefix,steps:actions,lane:w.lane}
    const inputs = saved ? [digest(saved)] : []
    const good = trace(probe,legacy,expected,saved,inputs)
    const bad = trace(probe,legacy,variant,saved,inputs)
    for (const rows of [good,bad]) {
      representable(rows)
      for (const row of rows) shape(row,keys,'replay checkpoint')
    }
    if (original) need(equal(good,target) && equal(bad,faulty),'Adapters did not reproduce the recorded observations')
    const first = good.findIndex((row,i)=>!equal(row,bad[i]))
    if (first!==actions.length) return null
    const fields = keys.filter(k=>!equal(good[first][k],bad[first][k]))
    if (!equal(fields,w.fields) || fields.some(k=>!equal(good[first][k],target.at(-1)[k]) ||
      !equal(bad[first][k],faulty.at(-1)[k]))) return null
    return {good,bad,inputs}
  }
  let chosen = {prefix:w.prefix,actions:w.actions}
  let confirmed = replay(chosen,true)
  need(confirmed,'Original failure was not reproducible')
  let trials = 0, exhausted = false
  for (const test of smaller(w)) {
    if (trials===maxTrials) { exhausted = true; break }
    trials++
    const evidence = replay(test)
    if (!evidence) continue
    chosen = test
    confirmed = evidence
    break
  }
  need(equal(replay(chosen),confirmed),'Unstable replay. Repeat with isolated stores')
  return {...result,reproduction:{...chosen,lane:w.lane,fields:w.fields,
    length:chosen.prefix.length+chosen.actions.length,trials,exhausted,
    shortestSubsequence:!exhausted,trace_sha256:digest(confirmed)}}
}

function mergedRevision(root,files) {
  const snapshot = sourceSnapshot(root,files)
  need(snapshot.files.every(file => file.hash !== null),'Missing declared merged source file')
  return snapshot.revision
}

function verify({policy,before,expected,plan,lock_sha256},root,authorFile,reviewFile) {
  const revision = mergedRevision(root,policy.files)
  const files = [authorFile,reviewFile].map(file => readObservations(file,24))
  const [author,review] = files.map(x => x.data)
  consistent(policy,plan,[before,expected,author,review])
  need(author.revision === revision && review.revision === revision,'Merged revision mismatch')
  need(author.actor !== review.actor && author.actor !== expected.actor,'Use a distinct reviewer and independent expected results')
  const failures = []
  let checked = 0, differences = 0, disagreements = 0
  const byRole = {preserve:0,exception:0,change:0,joint:0}
  for (const {id,lane,steps,mutation,transfer} of plan.paths) {
    for (const [step,target] of expected.rows[id].entries()) {
      checked++
      for (const [field,kind] of Object.entries(policy.checks)) {
        const observed = author.rows[id][step][field]
        const repeated = review.rows[id][step][field]
        const disputed = !equal(observed,repeated)
        if (!disputed && equal(observed,target[field])) continue
        if (disputed) disagreements++
        else { differences++; byRole[kind]++ }
        if (failures.length < 32) failures.push({id,lane,mutation,...(transfer != null ? {transfer} : {}),step,action:steps[step-1] ?? null,
          field,kind,issue:disputed ? 'disagreement' : 'mismatch'})
      }
    }
  }
  need(mergedRevision(root,policy.files) === revision,'Source changed during review')
  return {decision:differences ? 'reject' : disagreements ? 'review' : 'matched',scope,revision,lock_sha256,
    receipts:files.map(f => f.source_sha256),checked,differences,disagreements,byRole,failures,
    truncated:failures.length < differences+disagreements}
}

// A batch shares only one pinned reference within this synchronous call.
// Each receipt still passes the same challenge checks as the single-file API.
export function challengeBatch(policyFile,beforeFile,expectedFile,pin,files) {
  need(Array.isArray(files) && files.length>0 && files.length<=128 &&
    [...files].every(f=>typeof f==='string' && f.length) && new Set(files).size===files.length,
    'Use 1 to 128 distinct variant receipt paths')
  const inputs = [policyFile,beforeFile,expectedFile]
  const study = lock(...inputs)
  need(pin===study.lock_sha256,'Pre-edit evidence changed. Check the original lock digest')
  const executions = new Set()
  const results = Array.from(files,file=>{
    const receipt = readObservations(file,24)
    const result = challenge(study,receipt)
    need(!executions.has(receipt.data.execution),'Use a distinct execution for each variant')
    executions.add(receipt.data.execution)
    return result
  })
  const current = inputs.map(f=>readObservations(f,24).source_sha256)
  need(digest([study.plan.plan_sha256,...current])===pin,'The reference changed during this batch')
  return results
}

export function continuity(command,...args) {
  const counts = {plan:1,lock:3,challenge:5,check:7}
  need(Object.hasOwn(counts,command) && args.length === counts[command],
    'Use continuity plan POLICY | lock POLICY BEFORE EXPECTED | challenge POLICY BEFORE EXPECTED PIN VARIANT | check POLICY BEFORE EXPECTED PIN ROOT AUTHOR REVIEW')
  if (command === 'plan') return generate(readObservations(args[0],24).data)
  const study = lock(...args.slice(0,3))
  if (command === 'lock') return {decision:'locked',scope,lock_sha256:study.lock_sha256,
    plan_sha256:study.plan.plan_sha256,observations:study.plan.observations,
    ...(study.policy.version===2 ? {readers:readerContrasts(study.policy,study.plan,study.expected)} : {})}
  need(args[3] === study.lock_sha256,'Pre-edit evidence changed. Check the original lock digest')
  if (command === 'challenge') return challenge(study,readObservations(args[4],24))
  return verify(study,...args.slice(4))
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const result = continuity(...process.argv.slice(2))
    console.log(JSON.stringify(result,null,2))
    if (['review','survived'].includes(result.decision)) process.exitCode = 2
    if (result.decision === 'reject') process.exitCode = 1
  } catch (error) {
    const reason = error.code ? 'Cannot read evidence or selected project files' : error.message
    console.log(JSON.stringify({decision:'review',reason}))
    process.exitCode = 2
  }
}
