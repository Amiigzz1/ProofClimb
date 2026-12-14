// Observable, revision-bound task contracts. Files are data, never instructions.
import { isDeepStrictEqual } from 'node:util'
import { createHash } from 'node:crypto'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const label = s => typeof s === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(s)
const layers = new Set(['source', 'config', 'execution', 'ui', 'state', 'artifact', 'model'])
const areas = ['configuration','historical-data','database','integrations','jobs','policy','clients','recovery']
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x)
const only = (x, keys) => object(x) && Object.keys(x).every(k => keys.includes(k))
function requireValue(ok, reason) {
  if (!ok) throw new Error(reason)
}
export function validateGate(gate) {
  requireValue(only(gate, ['author','reviewers','checks','programs']) && label(gate.author) &&
    Array.isArray(gate.reviewers) && gate.reviewers.every(label), 'Name the author and reviewers')
  const actors = [gate.author, ...gate.reviewers]
  requireValue(new Set(actors.map(id => id.toLowerCase())).size === actors.length, 'Use distinct reviewers and author')
  requireValue(Array.isArray(gate.checks) && gate.checks.length &&
    new Set(gate.checks.map(c => c?.id)).size === gate.checks.length, 'Declare distinct checks')
  for (const check of gate.checks) {
    requireValue(only(check, ['id','layer','expect','area','authority']) && label(check.id) && layers.has(check.layer) &&
      check.expect !== undefined && check.expect !== null, 'Declare each check, layer and expected value')
    if (check.area !== undefined) requireValue(label(check.area), 'Use an area ID for ' + check.id)
    if (check.area === 'policy' || check.authority !== undefined)
      requireValue(typeof check.authority === 'string' && check.authority.trim().length > 2,
        'Reference the actual decision for policy checks. Keep unresolved choices in decisions.')
  }
  if (gate.programs !== undefined) {
    requireValue(gate.reviewers.length && only(gate.programs, actors) &&
      actors.every(id => Object.hasOwn(gate.programs, id) && /^[a-f0-9]{64}$/.test(gate.programs[id])) &&
      new Set(Object.values(gate.programs)).size === actors.length, 'Pin separate programs for every author and reviewer')
  }
  return actors
}

export function inputs(task, all) {
  return [...new Set([...(task.reads ?? all), ...task.writes])].sort()
}
export function scopeOf(task, snapshot) {
  const paths = new Set(inputs(task, snapshot.files.map(f => f.path)))
  const rows = snapshot.files.filter(f => paths.has(f.path))
  requireValue(paths.size === rows.length, 'Task references an untracked input')
  return sha(JSON.stringify(rows))
}

// A simulation may satisfy a declared model requirement only.
export function normalize(data) {
  if (data?.kind !== 'behavior') return data
  requireValue(data.layer === 'model' && data.decision === 'pass' && data.complete === true &&
    object(data.checks) && Object.values(data.checks).every(v => v === true) &&
    /^[a-f0-9]{64}$/.test(data.revision), 'Expected a complete passing behavior model')
  return { summary: 'SQLite model ' + data.revision,
    observations: Object.entries(data.checks).map(([id, actual]) => ({id, layer: 'model', actual})) }
}
export function checkResult(gate, data) {
  const output = normalize(data)
  requireValue(only(output, ['summary','observations']) &&
    typeof output.summary === 'string' && output.summary.trim().length >= 4 &&
    Array.isArray(output.observations), 'Provide a summary and observations')
  const seen = new Set()
  const checks = new Map(gate.checks.map(c => [c.id, c]))
  for (const row of output.observations) {
    const rule = checks.get(row?.id)
    requireValue(rule && only(row, ['id','layer','actual']) && !seen.has(row.id), 'Unknown or repeated observation')
    requireValue(rule.layer === row.layer, 'Wrong layer for ' + row.id + ', required ' + rule.layer)
    requireValue(isDeepStrictEqual(row.actual, rule.expect), 'Observed value differs for ' + row.id)
    seen.add(row.id)
  }
  requireValue(seen.size === checks.size, 'Missing checks: ' + [...checks.keys()].filter(id => !seen.has(id)).join(', '))
  return output.summary.trim()
}
export function envelope(task, scope, actor, result, program) {
  const ids = validateGate(task.gate)
  requireValue(ids.includes(actor), 'Unexpected witness')
  requireValue((task.gate.programs?.[actor] ?? null) === (program ?? null), 'Unapproved program for ' + actor)
  checkResult(task.gate, result)
  return { kind: 'observation', task: task.id, basis: task.basis, scope, actor, program: program ?? null, result }
}

export function checkReports(task, scope, files, read) {
  const actors = new Set(validateGate(task.gate))
  requireValue(files.length === actors.size, 'Provide one report per author and reviewer')
  const summaries = []
  for (const file of files) {
    const entry = JSON.parse(read(file).toString('utf8').replace(/^\uFEFF/, ''))
    requireValue(actors.delete(entry.actor), 'Repeated or unknown witness')
    const expected = envelope(task, scope, entry.actor, entry.result, entry.program)
    requireValue(isDeepStrictEqual(entry, expected), 'Wrong task, prerequisite or source revision in ' + file)
    summaries.push({ actor: entry.actor, summary: normalize(entry.result).summary })
  }
  return summaries
}

export function audit(board) {
  const rows = board.tasks.map(t => ({
    id: t.id, state: t.state, assurance: !t.gate ? 'attachment' : t.gate.programs ? 'programs' :
      t.gate.reviewers.length ? 'reported-review' : 'reported',
    layers: [...new Set(t.gate?.checks.map(c => c.layer) ?? [])],
    declared: t.gate?.checks.length ?? 0, historical: t.historical === true,
    matched: t.state === 'done' && board.status !== 'review' ? t.matched ?? 0 : 0,
    questions: t.decisions ?? [], reasons: t.reasons
  }))
  const sum = name => rows.reduce((n, r) => n + r[name], 0)
  const questions = rows.flatMap(r => r.questions.map(question => ({ task: r.id, question })))
  const attachments = rows.filter(r => !r.declared).map(r => r.id)
  const models = rows.filter(r => r.layers.includes('model')).map(r => r.id)
  const boundaryChecks = board.tasks.flatMap(task => (task.gate?.checks ?? []).filter(c => c.area).map(c => ({
    area:c.area, task:task.id, check:c.id, layer:c.layer,
    status:task.historical ? 'historical' : task.matched && board.status !== 'review'
      ? c.layer === 'model' ? 'simulated' : 'matched' : 'pending',
    ...(c.authority ? { authority:c.authority } : {})
  })))
  return { status: board.status, complete: board.complete, revision: board.revision,
    declared: sum('declared'), matched: sum('matched'), attachments, models, questions,
    historical: rows.filter(r => r.historical).map(r => r.id),
    boundaryChecks, unassessedAreas: areas.filter(area => !boundaryChecks.some(row => row.area === area)),
    tracked: [...new Set([...board.inputs, ...board.tasks.flatMap(t => [...(t.reads ?? []), ...t.writes])])],
    tasks: rows, limits: ['Only declared checks and tracked paths were assessed.',
      'Local roles and file hashes cannot authenticate reviewers or prove external behavior.',
      'Model observations describe a simulation. Confirm production assumptions separately.'] }
}
