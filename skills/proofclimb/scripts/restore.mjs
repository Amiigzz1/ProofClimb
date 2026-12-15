// Inspect detached synthetic saves. No CLI command imports an adapter or writes a migration.
import { isDeepStrictEqual as equal } from 'node:util'
import { pathToFileURL } from 'node:url'
import { digest, need } from './progress.mjs'
import { label, readObservations, shape } from './witness.mjs'

const hex = value => typeof value==='string' && /^[a-f0-9]{64}$/.test(value)
const object = value => value!==null && typeof value==='object' && !Array.isArray(value)
const size = (items,limit) => Array.isArray(items) && items.length>=1 && items.length<=limit
const version = n => Number.isSafeInteger(n) && n>0
const scope = 'Offline evidence for this archive, log, oracle and declared actions only. No live data changed by the CLI.'

function safe(value,depth=0) {
  if (typeof value==='number') {
    need(Number.isFinite(value) && !Object.is(value,-0) &&
      (!Number.isInteger(value) || Number.isSafeInteger(value)),'Use finite lossless numbers or strings')
  }
  if (value===null || typeof value!=='object') return
  need(depth<24,'Use at most 24 nested levels')
  for (const child of Object.values(value)) safe(child,depth+1)
}

function copy(value) {
  safe(value)
  const raw = JSON.stringify(value)
  need(raw && Buffer.byteLength(raw)<=1024*1024,'Use bounded JSON up to 1 MiB')
  const cloned = JSON.parse(raw)
  need(equal(cloned,value),'Use lossless plain JSON')
  return cloned
}

function validateSteps(steps) {
  need(size(steps,64) && steps.every(label),'Use 1 to 64 named follow-up actions')
}

function archivePin(record) {
  shape(record,['version','snapshot','events','expected','steps','control'],'archive')
  const {snapshot,expected,events,steps,control} = record
  need(record.version===1 && snapshot!==null && expected!==null,'Supply an archive and expected snapshot')
  validateSteps(steps)
  shape(control,['count','versions','log_sha256','trace_sha256'],'independent control')
  need(size(control.versions,32) && control.versions.every(version) &&
    new Set(control.versions).size===control.versions.length,'Declare supported log versions')
  need(hex(control.trace_sha256) && hex(control.log_sha256),'Supply independent SHA-256 controls')
  need(size(events,4096) && events.length===control.count,'Missing or truncated history')
  const ids = new Set()
  for (const [index,event] of events.entries()) {
    need(object(event) && event.seq===index+1,'Log gap or wrong event order')
    need(typeof event.id==='string' && event.id.trim() && event.id.length<=128 && !ids.has(event.id),
      'Use distinct event identities')
    ids.add(event.id)
    need(control.versions.includes(event.version),'Unsupported log version')
  }
  need(digest(events)===control.log_sha256,'Log differs from the independent manifest')
  return digest({format:'restore-1',record})
}

export function pin(input) {
  const record = copy(input)
  return {decision:'pinned',pin:archivePin(record),events:record.events.length,scope}
}

// Compare uninterrupted execution with cold restarts, including the final save.
// The independent control must itself survive every restart without losing state.
function trace(app,initial,steps) {
  let total = 0
  function run(schedule) {
    let state = copy(initial)
    const rows = []
    function observe(effect) {
      const saved = copy(app.snapshot(copy(state)))
      const value = copy(app.observe(copy(state),copy(effect)))
      need(saved!==null && value!==null,'Missing persisted state or readback')
      const restart = schedule==='each' || schedule===rows.length
      if (restart) state = copy(app.resume(copy(saved)))
      const opened = restart ? copy(app.snapshot(copy(state))) : saved
      const opening = copy(app.observe(copy(state),null))
      need(opened!==null && opening!==null,'Missing restart observation')
      const row = [saved,effect,value,opened,opening]
      total += Buffer.byteLength(JSON.stringify(row))
      need(total<=32*1024*1024,'Split long restore traces')
      rows.push(digest(row))
      return saved
    }
    const opened = observe(null)
    for (const token of steps) {
      const next = app.step(state,token)
      shape(next,['state','effect'],'transition')
      state = copy(next.state)
      observe(copy(next.effect))
    }
    return {state:digest(opened),trace:digest(rows)}
  }
  const direct = run('none')
  // Reopening too often can reset a latent error before it becomes observable.
  let stable = equal(direct,run('each'))
  for (let i=0;stable && i<=steps.length;i++) stable = equal(direct,run(i))
  return {...direct,stable}
}

export function referenceTrace(reference,expected,steps) {
  validateSteps(steps)
  const saved = copy(expected)
  const result = trace(reference,reference.resume(copy(saved)),copy(steps))
  need(result.stable && result.state===digest(saved),'Reference cannot round-trip the expected state')
  return result.trace
}

function metadata(meta) {
  shape(meta,['actor','execution','revision','environment'],'collector')
  need(label(meta.actor) && label(meta.execution) && hex(meta.revision) && hex(meta.environment),
    'Supply named collectors and SHA-256 revision and environment digests')
}

function matches(row,record) {
  return row.stable && row.state===digest(record.expected) && row.trace===record.control.trace_sha256
}

// Trusted synchronous adapters only. Every call receives a fresh detached copy of its inputs.
export function rehearse(input,pinned,collector,app) {
  const record = copy(input), meta = copy(collector)
  metadata(meta)
  const pin = archivePin(record)
  need(pin===pinned,'Archive or control drift')
  const {snapshot,events,steps} = record
  const open = value => trace(app,app.resume(copy(value)),steps)
  const direct = open(snapshot)
  const rebuilt = trace(app,app.rebuild(copy(events)),steps)
  const receipt = {meta,pin,direct,rebuilt,trial:null}
  if (!direct.stable || !matches(rebuilt,record)) return receipt
  const migrate = original => copy(app.migrate(copy(original),copy(events)))
  const proposed = migrate(snapshot)
  need(proposed!==null,'Missing migration output')
  const resumed = open(proposed)
  const repeat = migrate(snapshot)
  const twice = migrate(proposed)
  const backup = copy(app.rollback(copy(proposed),copy(snapshot)))
  receipt.trial = {
    output:digest(proposed),resumed,repeat:digest(repeat),twice:digest(twice),
    backup:digest(backup),restored:open(backup)
  }
  return receipt
}

function validateRow(row) {
  shape(row,['state','trace','stable'],'observation digests')
  need(typeof row.stable==='boolean' && hex(row.state) && hex(row.trace),'Invalid trace or state digest')
}

function validateReceipt(r,record,pinned) {
  shape(r,['meta','pin','direct','rebuilt','trial'],'rehearsal receipt')
  metadata(r.meta)
  need(r.pin===pinned,'Different archive or controls')
  validateRow(r.direct)
  validateRow(r.rebuilt)
  if (!r.direct.stable || !matches(r.rebuilt,record)) {
    need(r.trial===null,'Do not migrate from a disputed replay')
    return
  }
  shape(r.trial,['output','resumed','repeat','twice','backup','restored'],'migration trial')
  for (const key of ['output','repeat','twice','backup']) need(hex(r.trial[key]),'Invalid migration digest')
  validateRow(r.trial.resumed)
  validateRow(r.trial.restored)
}

// A positive decision always requires matching receipts from two collectors.
export function compare(input,pinned,first,second) {
  const record = copy(input)
  need(archivePin(record)===pinned,'Archive or control drift')
  const a = copy(first)
  validateReceipt(a,record,pinned)
  const info = {scope,pin:pinned,revision:a.meta.revision}
  const review = reason => ({...info,decision:'review',reason})
  if (second===undefined) return review('Missing independent rehearsal')
  const b = copy(second)
  validateReceipt(b,record,pinned)
  if (a.meta.actor===b.meta.actor || a.meta.execution===b.meta.execution) return review('Use distinct reviewers and executions')
  if (a.meta.revision!==b.meta.revision || a.meta.environment!==b.meta.environment) return review('Revision or environment drift')
  if (!['direct','rebuilt','trial'].every(k=>equal(a[k],b[k]))) return review('Rehearsals disagree')
  if (!a.rebuilt.stable || !a.direct.stable || (a.trial && !a.trial.resumed.stable)) {
    return review('A cold restart changed observable behavior or persisted state')
  }
  if (!a.trial) return review('Log replay disagrees with the independent target')
  const {output,resumed,repeat,twice,backup,restored} = a.trial
  if (output!==digest(record.expected) || !matches(resumed,record)) return review('Migrated state or follow-up differs')
  if (repeat!==output) return review('Migration was not repeatable')
  if (twice!==output) return review('Migration was not idempotent')
  if (backup!==digest(record.snapshot) || !equal(restored,a.direct)) return review('Rollback did not restore the original')
  const clean = matches(a.direct,record)
  if (!clean && output===backup) return review('Unchanged snapshot produced different observations')
  return {...info,decision:clean ? 'clean' : 'repairable',snapshotChanged:output!==backup,
    openingChanged:a.direct.state!==resumed.state,traceChanged:a.direct.trace!==resumed.trace,
    observations:record.steps.length+1,receipts:[digest(a),digest(b)]}
}

export function restore(command,...args) {
  const read = file=>readObservations(file,24,true).data
  if (command==='pin' && args.length===1) return pin(read(args[0]))
  need(command==='check' && [3,4].includes(args.length),'Use restore pin ARCHIVE | restore check ARCHIVE PIN RUN [REVIEW]')
  return compare(read(args[0]),args[1],read(args[2]),args.length===4 ? read(args[3]) : undefined)
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try {
    const result = restore(...process.argv.slice(2))
    console.log(JSON.stringify(result,null,2))
    if (result.decision==='review') process.exitCode=2
  } catch (error) {
    console.log(JSON.stringify({decision:'review',reason:error.code ? 'Cannot read restore evidence' : error.message}))
    process.exitCode=2
  }
}
