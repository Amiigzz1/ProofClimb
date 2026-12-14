// Project a saved mission into a board. Only the mission CLI supplies live source hashes.
import { createHash } from 'node:crypto'
import { checkReports, scopeOf } from './contract.mjs'

export function need(ok, reason) {
  if (!ok) throw new Error(reason)
}
export const digest = value => createHash('sha256').update(Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex')
export function loadState(bytes) {
  const { checksum, ...state } = JSON.parse(bytes)
  need(state.version === 1 && digest(state) === checksum, 'Invalid mission checkpoint. Inspect the saved state before resuming.')
  return state
}
export function pathsFor(roadmap) {
  return [...new Set([...(roadmap.inputs ?? []), ...roadmap.tasks.flatMap(t => [...(t.reads ?? []), ...(t.writes ?? [])])])].sort()
}
export function differences(before, now) {
  const hashes = new Map(now.files.map(f => [f.path, f.hash]))
  return before.files.filter(f => hashes.get(f.path) !== f.hash).map(f => f.path)
}
export function proofs(files, read) {
  need(files.length && new Set(files).size === files.length, 'Supply distinct evidence files')
  return files.map(path => {
    need(!/^(?:(?:mission|fleet)\.lock|(?:tasks|mission|board|tasks\.before-mission|graph|adapt|team|coordination)\.json)$/i.test(path),
      'Use observed results as evidence')
    const bytes = read(path)
    need(bytes.toString('utf8').trim(), 'Empty evidence ' + path)
    return { path, hash: digest(bytes) }
  })
}
export function progress(roadmap, ordered, state, read, live) {
  const { objective, phases, inputs = [] } = roadmap
  need(objective && phases && pathsFor(roadmap).length, 'Describe the objective, phases and tracked inputs or writes')
  const key = revision => digest([state.identity, revision, roadmap])
  const approved = state.approval?.planHash === key(state.anchor)
  const planHash = key(approved ? state.anchor : live?.revision ?? state.snapshot.revision)
  const changed = live ? differences(state.snapshot, live) : []
  const records = new Map(state.records.map(r => [r.id, r]))
  const blocks = new Map(state.blocks.map(b => [b.id, b]))
  const tasks = [], valid = new Map(), available = []
  for (const t of ordered) {
    const { id, after = [], writes = [] } = t
    need(t.phase && t.action && t.check && t.rollback && t.risks?.length && t.priority !== undefined,
      'Complete the roadmap fields for ' + id)
    need(!t.trace && !t.evidence && !t.basis, 'Use mission adopt or finish to bind evidence to ' + id)
    need(t.kind !== 'implement' || writes.length, 'Declare exact writes for ' + id)
    const reasons = (t.decisions ?? []).map(q => 'Decision: ' + q)
    if (t.expires && Date.parse(t.expires) <= Date.now()) reasons.push('Expired at ' + t.expires)
    const waiting = after.filter(dep => !valid.has(dep))
    if (waiting.length) reasons.push('Waiting for ' + waiting.join(', '))
    if (blocks.has(id)) reasons.push(blocks.get(id).reason)
    const basis = digest([objective, inputs, t, after.map(dep => valid.get(dep))])
    const row = { ...t, after, writes, reasons, basis }
    if (t.gate) row.scope = scopeOf(row, live ?? state.snapshot)
    const record = records.get(id)
    const eligible = !reasons.length
    if (record) {
      if (record.basis !== basis) reasons.push('Task or prerequisites changed. Recheck the result.')
      try {
        const fresh = proofs(record.proof.map(p => p.path), read)
        if (digest(fresh) !== digest(record.proof)) reasons.push('Evidence changed. Recheck the result.')
        if (t.gate) {
          row.witnesses = checkReports({ ...row, basis: record.basis }, record.scope, record.proof.map(p => p.path), read)
          row.historical = row.scope !== record.scope
          if (t.kind === 'verify' && t === ordered.at(-1) && row.scope !== record.scope)
            reasons.push('Verification inputs changed. Repeat the checks.')
        }
      } catch (error) { reasons.push('Evidence: ' + error.message) }
      row.evidence = record.proof.map(p => p.path)
      row.observed = record.observed
      row.revision = record.revision
      if (!reasons.length) valid.set(id, digest(record))
    }
    if (valid.has(id)) row.state = 'done'
    else if (!eligible) row.state = 'blocked'
    else if (record) row.state = 'stale'
    else row.state = approved ? 'ready' : 'waiting'
    if (eligible && !valid.has(id)) available.push(row)
    if (t.gate) {
      row.checksRequired = t.gate.checks.length
      row.layers = [...new Set(t.gate.checks.map(c => c.layer))]
      row.reviewers = t.gate.reviewers
      row.matched = valid.has(id) && !row.historical && !changed.length ? row.checksRequired : 0
    }
    tasks.push(row)
  }
  available.sort((a, b) => a.priority - b.priority)
  const current = state.active && tasks.find(t => t.id === state.active.id)
  const conflicted = state.active && (!approved || !available.includes(current) || current.basis !== state.active.basis)
  if (current) {
    current.checkpoint = state.active.checkpoint
    if (!conflicted) current.state = 'active'
  }
  const complete = approved && valid.size === tasks.length && !changed.length && !state.active
  const status = changed.length || conflicted ? 'review' : !approved ? 'awaiting_approval'
    : complete ? 'complete' : state.paused ? 'paused' : current ? 'running' : available.length ? 'ready' : 'blocked'
  const next = available.find(t => t !== current)?.id ?? null
  const ready = available.filter(t => t !== current).map(t => t.id)
  return {
    objective, phases, inputs, planHash, approved, status, complete, changed,
    active: state.active?.id ?? null, next: state.handoff?.id ?? next,
    checkpoint: state.active?.checkpoint ?? state.handoff?.checkpoint ?? null, paused: state.paused,
    revision: live?.revision ?? state.snapshot.revision, sourceChecked: Boolean(live),
    sequence: state.events.length, lastEvent: state.events.at(-1)?.action,
    order: tasks.map(t => t.id), done: [...valid.keys()], ready,
    blocked: tasks.filter(t => t.state === 'blocked').map(t => t.id),
    batches: ready.map(id => [id]), tasks
  }
}
