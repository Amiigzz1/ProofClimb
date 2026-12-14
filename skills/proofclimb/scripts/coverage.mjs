#!/usr/bin/env node
// Enumerate obligations from the domain contract before reading any observation.
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { layers, validateFile } from './trace.mjs'
import { htmlCoverage } from './coverage-report.mjs'

const present = value => typeof value === 'string' && value.length > 0 && value.trim() === value
const scalar = v => typeof v === 'boolean' || Number.isFinite(v) || present(v)
const object = o => o && typeof o === 'object' && !Array.isArray(o)
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const exists = path => lstatSync(path, { throwIfNoEntry: false })
const key = ({ transition, phase, actor, surface }) => JSON.stringify([transition, phase, actor, surface])
function need(ok, message) {
  if (!ok) throw new Error(message)
}
function fields(value, allowed) {
  need(object(value) && Object.keys(value).every(k => allowed.includes(k)), 'Expected fields from ' + allowed.join(', '))
}
function list(values, min = 1) {
  need(Array.isArray(values) && values.length >= min && values.every(present) &&
    new Set(values).size === values.length, 'Expected distinct nonempty labels')
  return values
}
function load(file) {
  need(lstatSync(file).isFile(), 'Expected a regular file')
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
}

// A discovery report is optional. Every attached field and potential consumer needs a disposition.
function reconcile(root, contract) {
  const report = join(root, 'links.json')
  if (!exists(report)) return { outstanding: [] }
  const leads = load(report)
  const reviewed = contract.reviewed ?? {}
  need(object(reviewed) && Object.values(reviewed).every(present), 'Explain each reviewed lead')
  const sources = new Set(Object.values(contract.relations).map(r => r.source))
  const covered = new Set([...sources].map(s => s.split('.').at(-1)))
  const owners = [...Object.values(contract.surfaces).map(s => s.owner), ...Object.values(contract.relations).map(r => r.writer)]
  const outstanding = []
  list(leads.fields.map(f => f.name), 0)
  for (const { name, qualifiers } of leads.fields) {
    if (list(qualifiers, 0).length) {
      for (const alias of qualifiers) {
        const qualified = alias + '.' + name
        if (!sources.has(qualified) && !Object.hasOwn(reviewed, qualified) &&
          !(qualifiers.length === 1 && sources.has(name))) outstanding.push('Field ' + qualified)
      }
    } else if (!covered.has(name) && !Object.hasOwn(reviewed, name)) outstanding.push('Field ' + name)
  }
  for (const file of list(leads.consumers, 0)) {
    if (!owners.some(s => s === file || s.startsWith(file + ':')) && !Object.hasOwn(reviewed, file))
      outstanding.push('Consumer ' + file)
  }
  if (leads.incomplete && !Object.hasOwn(reviewed, 'scan')) outstanding.push('Reconcile the incomplete scan')
  const scope = join(root, 'scope.json')
  if (exists(scope)) {
    const scoped = load(scope).files
    const paths = new Set(scoped.map(f => f.path))
    for (const path of [leads.focus, ...leads.consumers]) {
      if (!paths.has(path) && !Object.hasOwn(reviewed, path)) outstanding.push('Outside scope ' + path)
    }
    for (const { path, hash } of scoped) {
      if (leads.hashes && Object.hasOwn(leads.hashes, path) && hash !== leads.hashes[path])
        outstanding.push('Stale discovery for ' + path)
    }
  }
  return { outstanding, leads }
}

export function contractFor(root) {
  need(lstatSync(root).isDirectory(), 'Use a private run directory')
  const file = join(root, 'coverage.json')
  if (!exists(file)) return null
  const c = load(file)
  fields(c, ['context', 'relations', 'surfaces', 'transitions', 'questions', 'reviewed', 'targets'])
  need(present(c.context) && object(c.relations) && object(c.surfaces), 'Identify the context, relations and surfaces')
  const relations = list(Object.keys(c.relations))
  const surfaces = list(Object.keys(c.surfaces))
  const used = new Set()
  for (const rule of Object.values(c.relations)) {
    fields(rule, ['source', 'writer', 'timing'])
    need([rule.source, rule.writer, rule.timing].every(present), 'Identify each source, writer and capture time')
  }
  for (const s of Object.values(c.surfaces)) {
    fields(s, ['owner', 'uses', 'layer'])
    need(present(s.owner) && layers.has(s.layer), 'Supply the deciding owner and evidence layer for each surface')
    for (const name of list(s.uses)) {
      need(Object.hasOwn(c.relations, name), 'Unknown relation ' + name)
      used.add(name)
    }
  }
  const obligations = new Map()
  need(Array.isArray(c.transitions), 'Declare transitions')
  list(c.transitions.map(t => t.id))
  for (const t of c.transitions) {
    fields(t, ['id', 'changes', 'preserves', 'actors', 'phases'])
    const named = list([...list(t.changes, 0), ...list(t.preserves, 0)])
    need(named.length === relations.length && named.every(r => Object.hasOwn(c.relations, r)),
      'Classify each relation once under changes or preserves for ' + t.id)
    list(t.phases, 2)
    list(t.actors)
    need(obligations.size + t.phases.length * t.actors.length * surfaces.length <= 10000,
      'Split this investigation into smaller contracts of at most 10000 cells')
    for (const phase of t.phases) for (const actor of t.actors) for (const surface of surfaces) {
      const address = { transition: t.id, phase, actor, surface }
      obligations.set(key(address), { ...address, layer: c.surfaces[surface].layer })
    }
  }
  const targets = new Map()
  need(c.targets === undefined || Array.isArray(c.targets), 'Expected a list of intended changes')
  for (const target of c.targets ?? []) {
    fields(target, ['transition', 'phase', 'actor', 'surface', 'value'])
    const k = key(target)
    need(obligations.has(k) && scalar(target.value) && !targets.has(k), 'Invalid or duplicate target')
    targets.set(k, target.value)
  }
  const { outstanding, leads } = reconcile(root, c)
  for (const name of relations) if (!used.has(name)) outstanding.push('Untraced relation ' + name)
  const questions = list(c.questions === undefined ? [] : c.questions, 0)
  return { context: c.context, relations: c.relations, surfaces: c.surfaces, obligations, targets, questions, outstanding,
    digest: digest([c, leads]) }
}

export function template(contract, revision) {
  const groups = new Map()
  for (const { transition, phase, actor, layer, surface } of contract.obligations.values()) {
    const k = JSON.stringify([transition, phase, actor, layer])
    if (!groups.has(k)) groups.set(k, { transition, phase, actor, layer, values: Object.create(null), file: null })
    groups.get(k).values[surface] = null
  }
  return { context: contract.context, revision, rows: [...groups.values()] }
}

export function coverage(root, id, revision, contract = contractFor(root)) {
  need(contract && typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id) && present(revision),
    'Provide coverage.json and the round ID and revision')
  const folder = join(root, id)
  const index = join(root, 'coverage')
  const scope = join(root, 'scope.json')
  if (id === '0' && exists(scope)) need(load(scope).revision === revision, 'Coverage differs from the selected baseline')
  const file = join(index, id + '.json')
  if (exists(index)) need(lstatSync(index).isDirectory(), 'Expected a regular coverage directory')
  const record = exists(file) ? load(file) : { context: contract.context, revision, rows: [] }
  fields(record, ['context', 'revision', 'rows'])
  need(record.revision === revision && record.context === contract.context, 'Coverage revision or context mismatch')
  need(Array.isArray(record.rows), 'Provide a rows array')
  const observations = new Map()
  const checked = new Set()
  for (const row of record.rows) {
    fields(row, ['transition', 'phase', 'actor', 'layer', 'values', 'file'])
    need((layers.has(row.layer) || row.layer === 'model') && object(row.values) && Object.keys(row.values).length,
      'Expected an observation layer and surface values')
    for (const [surface, value] of Object.entries(row.values)) {
      const k = key({ transition: row.transition, phase: row.phase, actor: row.actor, surface })
      need(contract.obligations.has(k), 'Observation outside the declared transitions ' + k)
      need(value === null || scalar(value), 'Use a Boolean, finite number, nonempty label or null')
      if (value !== null || row.file !== null) {
        if (!checked.has(row.file)) {
          need(lstatSync(folder).isDirectory(), 'Expected a regular round directory')
          validateFile(folder, row.file)
          checked.add(row.file)
        }
      }
      if (!observations.has(k)) observations.set(k, [])
      observations.get(k).push({ layer: row.layer, value, file: row.file })
    }
  }
  const gaps = [], cells = [], groups = new Map(), order = new Map()
  for (const [k, slot] of contract.obligations) {
    const { transition, phase, actor } = slot
    order.set(JSON.stringify([transition, phase, actor]), { transition, phase, actor })
    const rows = observations.get(k) ?? []
    const actual = rows.filter(r => r.layer === slot.layer)
    const values = new Set(actual.map(r => r.value))
    const unknown = values.delete(null)
    const reason = values.size > 1 ? 'conflict' : unknown ? 'inconclusive' :
      !actual.length ? (rows.length ? 'wrong layer' : 'missing') : null
    if (reason) {
      gaps.push({ ...slot, reason, observed: [...new Set(rows.map(r => r.layer))], signals: rows })
      continue
    }
    const value = actual[0].value
    cells.push({ ...slot, value, files: [...new Set(actual.map(r => r.file))] })
    const group = JSON.stringify([transition, phase, actor, typeof value])
    if (!groups.has(group)) groups.set(group, { transition, phase, actor, values: Object.create(null) })
    groups.get(group).values[slot.surface] = value
  }
  const differences = [...groups.values()].filter(g => new Set(Object.values(g.values)).size > 1)
  const { outstanding, questions, context } = contract
  return { decision: gaps.length || questions.length || outstanding.length ? 'pending' : 'covered',
    context, required: contract.obligations.size, covered: cells.length, gaps, outstanding, questions,
    differences, cells, digest: digest(record), order: [...order.values()], relations: contract.relations, surfaces: contract.surfaces,
    note: 'Only the declared cases were checked. Different surfaces can have different meanings. Review the underlying evidence.' }
}

// Treat undeclared differences as regressions. A known difference between two consumers is preserved individually.
export function deviations(contract, baseline, candidate) {
  const expected = new Map(baseline.cells.map(cell => [key(cell), cell.value]))
  for (const [k, value] of contract.targets) expected.set(k, value)
  return candidate.cells.filter(cell => expected.get(key(cell)) !== cell.value).map(key)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [root, id, revision, flag] = process.argv.slice(2)
    need(root && id && present(revision) && (process.argv.length === 5 ||
      process.argv.length === 6 && ['--template', '--html', '--html-ar'].includes(flag)),
      'Usage: node coverage.mjs RUN ID REVISION [--template | --html | --html-ar]')
    const contract = contractFor(root)
    need(contract, 'Prepare RUN/coverage.json first')
    const result = flag === '--template' ? template(contract, revision) : coverage(root, id, revision, contract)
    console.log(flag?.startsWith('--html') ? htmlCoverage(result, flag === '--html-ar') : JSON.stringify(result, null, 2))
    if (result.decision === 'pending') process.exitCode = 2
  } catch (err) {
    console.log(JSON.stringify({ decision: 'pending', reason: err.message }))
    process.exitCode = 2
  }
}
