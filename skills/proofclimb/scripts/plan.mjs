#!/usr/bin/env node
// Read private records only. Project paths describe ownership and are never opened.
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { trace } from './trace.mjs'
import { loadState, progress } from './progress.mjs'
import { validateGate } from './contract.mjs'

const label = s => typeof s === 'string' && s.trim() === s && s.length > 0
const object = v => v && typeof v === 'object' && !Array.isArray(v)
const hash = value => createHash('sha256').update(Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex')
const validId = s => label(s) && /^[A-Za-z0-9_-]+$/.test(s)
function need(ok, message) {
  if (!ok) throw new Error(message)
}
function fields(value, allowed) {
  need(object(value), 'Expected an object')
  for (const name of Object.keys(value)) need(allowed.includes(name), 'Unknown field ' + name)
}
export function pathParts(name) {
  need(label(name) && !/[\\:*?"<>|\x00-\x1f]/.test(name) &&
    name.split('/').every(part => part && !/[. ]$/.test(part)), 'Use a literal relative path with forward slashes: ' + name)
  return name.split('/')
}
export function read(root, name) {
  let file = root
  for (const part of pathParts(name)) {
    file = join(file, part)
    const stat = lstatSync(file, { throwIfNoEntry: false })
    need(stat && !stat.isSymbolicLink(), 'Missing or linked file ' + name)
  }
  const stat = lstatSync(file)
  need(stat.isFile() && stat.size, 'Expected a nonempty regular file ' + name)
  return readFileSync(file)
}
const json = (root, file) => JSON.parse(read(root, file).toString('utf8').replace(/^\uFEFF/, ''))

function validate(t) {
  fields(t, ['id', 'kind', 'accept', 'after', 'writes', 'decisions', 'evidence', 'trace', 'expires', 'basis',
    'phase', 'priority', 'action', 'check', 'rollback', 'risks', 'gate', 'reads'])
  if (t.gate !== undefined) validateGate(t.gate)
  need(validId(t.id), 'Invalid task ID')
  need(['discover', 'implement', 'verify'].includes(t.kind), 'Invalid kind for ' + t.id)
  need(label(t.accept) && /[\p{L}\p{N}]/u.test(t.accept) &&
    !/^(todo|tbd|done|fix|fixme|ok|works?|pass|n\/a)[.!?]*$/i.test(t.accept), 'Describe an observable outcome for ' + t.id)
  if (t.phase !== undefined) need(validId(t.phase), 'Invalid phase for ' + t.id)
  if (t.priority !== undefined) need(Number.isSafeInteger(t.priority) && t.priority >= 0, 'Invalid priority for ' + t.id)
  for (const key of ['action', 'check', 'rollback']) {
    if (t[key] !== undefined) need(label(t[key]), 'Describe ' + key + ' for ' + t.id)
  }
  for (const key of ['after', 'reads', 'writes', 'decisions', 'evidence', 'risks']) {
    const list = t[key]
    if (list !== undefined) need(Array.isArray(list) && list.every(label) && new Set(list).size === list.length,
      'List distinct strings in ' + t.id + '.' + key)
  }
  need(t.kind === 'implement' || !t.writes?.length, 'Declare edits in an implement task: ' + t.id)
  t.writes?.forEach(pathParts)
  t.reads?.forEach(pathParts)
  if (t.evidence) {
    need(t.evidence.length, 'List evidence files or omit evidence for ' + t.id)
    t.evidence.forEach(pathParts)
  }
  if (t.trace !== undefined) {
    fields(t.trace, ['id', 'revision', 'expect'])
    const { id, revision, expect } = t.trace
    need(validId(id) && label(revision) && object(expect) && Object.keys(expect).length &&
      Object.entries(expect).every(([k, v]) => label(k) && typeof v === 'boolean'), 'Invalid trace expectations for ' + t.id)
  }
  if (t.basis !== undefined) need(label(t.basis), 'Invalid basis for ' + t.id)
  if (t.expires !== undefined) {
    const time = Date.parse(t.expires)
    need(label(t.expires) && Number.isFinite(time) &&
      new Date(time).toISOString() === t.expires.replace(/(\d\d:\d\d:\d\d)Z$/, '$1.000Z'), 'Use a UTC expiry for ' + t.id)
  }
}

export function ordered(input) {
  fields(input, ['tasks', 'objective', 'phases', 'inputs', 'newProject'])
  if (input.newProject !== undefined) need(typeof input.newProject === 'boolean', 'Use a boolean for newProject')
  if (input.objective !== undefined) need(label(input.objective), 'Describe the objective')
  if (input.inputs !== undefined) {
    need(Array.isArray(input.inputs), 'List project inputs')
    input.inputs.forEach(pathParts)
  }
  const phases = new Set()
  if (input.phases !== undefined) {
    need(Array.isArray(input.phases) && input.phases.length, 'List named phases')
    for (const phase of input.phases) {
      fields(phase, ['id', 'title'])
      need(validId(phase.id) && label(phase.title) && !phases.has(phase.id), 'Use distinct named phases')
      phases.add(phase.id)
    }
  }
  need(Array.isArray(input.tasks) && input.tasks.length, 'List at least one task')
  const byId = new Map(), visiting = new Set(), sorted = new Map()
  for (const t of input.tasks) {
    validate(t)
    if (phases.size && t.phase) need(phases.has(t.phase), 'Unknown phase ' + t.phase)
    need(!byId.has(t.id), 'Duplicate task ' + t.id)
    byId.set(t.id, t)
  }
  function visit(id) {
    if (sorted.has(id)) return
    need(byId.has(id), 'Unknown dependency ' + id)
    need(!visiting.has(id), 'Dependency cycle at ' + id)
    visiting.add(id)
    const task = byId.get(id)
    task.after?.forEach(visit)
    visiting.delete(id)
    sorted.set(id, task)
  }
  byId.forEach(t => visit(t.id))
  return [...sorted.values()]
}

function evidence(root, t) {
  const files = new Set(t.evidence)
  const claims = []
  if (t.trace) {
    const { id, revision, expect } = t.trace
    const report = trace(root, id, revision, json(root, 'plan.json').proof)
    claims.push(report.digest)
    for (const [check, expected] of Object.entries(expect)) {
      const claim = report.claims.find(c => c.check === check)
      need(claim, 'Undeclared claim ' + check)
      need(claim.result === expected, check + ' at ' + claim.required + ' is ' + claim.state + ', expected ' + expected)
      claims.push(claim)
      for (const file of claim.files) files.add(id + '/' + file)
    }
  }
  return hash([t, claims, [...files].map(file => hash(read(root, file)))])
}

// Keep readers apart from writers. Unknown write scopes run alone.
function compatible(a, b) {
  if (a.kind !== b.kind) return false
  if (a.kind !== 'implement') return true
  if (!a.writes.length || !b.writes.length) return false
  const paths = task => task.writes.map(s => s.normalize().toLowerCase() + '/')
  return !paths(a).some(x => paths(b).some(y => x.startsWith(y) || y.startsWith(x)))
}

export function plan(root, mode) {
  root = resolve(root)
  need(lstatSync(root).isDirectory(), 'Expected a run directory')
  const input = json(root, 'tasks.json')
  if (lstatSync(join(root, 'mission.json'), { throwIfNoEntry: false })) {
    need(mode !== '--pin', 'Mission prerequisites are pinned automatically at dispatch')
    return progress(input, ordered(input), loadState(read(root, 'mission.json')), file => read(root, file))
  }
  need(!input.tasks.some(t => t.gate), 'Use mission init to enforce task contracts')
  const tasks = [], completed = new Map(), groups = []
  const now = Date.now()
  for (const t of ordered(input)) {
    const { id, kind, accept, after = [], writes = [], decisions = [] } = t
    const reasons = decisions.map(q => 'Decision: ' + q)
    const row = { id, kind, accept, after, writes, reasons }
    const waiting = after.filter(dep => !completed.has(dep))
    if (waiting.length) reasons.push('Waiting for ' + waiting.join(', '))
    else if (after.length) {
      row.basis = hash([id, kind, accept, writes, after.map(dep => [dep, completed.get(dep)])])
      if ((t.evidence || t.trace || t.basis) && t.basis !== row.basis)
        reasons.push(t.basis ? 'Prerequisites changed, recheck this task' : 'Missing basis for completed work')
    } else if (t.basis) reasons.push('Prerequisites removed, recheck this task')
    if (t.expires && Date.parse(t.expires) <= now) reasons.push('Expired at ' + t.expires)
    if (!reasons.length && (t.evidence || t.trace)) {
      try { completed.set(id, evidence(root, t)) }
      catch (error) { reasons.push('Evidence: ' + error.message) }
    }
    row.state = reasons.length ? 'blocked' : completed.has(id) ? 'done' : 'ready'
    tasks.push(row)
    if (row.state === 'ready') {
      if (mode === '--pin' && row.basis) t.basis = row.basis
      const group = groups.find(batch => batch.every(other => compatible(row, other)))
      if (group) group.push(row)
      else groups.push([row])
    }
  }
  if (mode === '--pin') return input
  const ids = rows => rows.map(t => t.id)
  const inState = state => ids(tasks.filter(t => t.state === state))
  return { complete: completed.size === tasks.length, order: ids(tasks), ready: inState('ready'),
    blocked: inState('blocked'), done: inState('done'), batches: groups.map(ids), tasks }
}

function markdown(report) {
  const lines = ['# Task plan', '', report.done.length + ' of ' + report.tasks.length + ' done.', '']
  if (report.status) lines.push(report.objective, '', 'Saved evidence only. Check source with mission status ROOT RUN.',
    report.status + ' · ' + (report.active ?? report.next ?? '—'), '')
  for (const t of report.tasks) {
    lines.push('- **' + t.id + '** (' + t.kind + ', ' + t.state + ') ' + t.accept)
    if (t.after.length) lines.push('  - After ' + t.after.join(', '))
    if (t.writes.length) lines.push('  - Writes ' + t.writes.join(', '))
    if (t.check) lines.push('  - ' + t.action, '  - Check · ' + t.check, '  - Recovery · ' + t.rollback)
    if (t.observed) lines.push('  - ' + t.observed, '  - ' + t.evidence.join(', '))
    if (t.checkpoint) lines.push('  - ' + t.checkpoint)
    for (const reason of t.reasons) lines.push('  - ' + reason)
  }
  if (report.batches.length) lines.push('', '## Ready batches', '', ...report.batches.map(b => '- ' + b.join(', ')))
  return lines.join('\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [root, flag] = process.argv.slice(2)
    need(root && process.argv.length <= 4 && [undefined, '--markdown', '--pin'].includes(flag),
      'Usage: node plan.mjs RUN [--markdown | --pin]')
    const report = plan(root, flag)
    console.log(flag === '--markdown' ? markdown(report) : JSON.stringify(report, null, 2))
  } catch (error) {
    console.log(JSON.stringify({ complete: false, reason: error.message }))
    process.exitCode = 2
  }
}
