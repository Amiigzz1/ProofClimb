// Relate a declared behavior delta to the current, approved mission. No project code is loaded.
import { lstatSync, readFileSync } from 'node:fs'
import { isDeepStrictEqual as same } from 'node:util'
import { inspect } from './mission.mjs'
import { inputs } from './contract.mjs'
import { pathParts } from './plan.mjs'
import { digest, need, pathsFor } from './progress.mjs'
import { sourceSnapshot } from './run.mjs'

const id = x => typeof x === 'string' && /^[\w-]{1,96}$/.test(x)
const text = x => typeof x === 'string' && x.trim() === x && x.length <= 1024 &&
  /[\p{L}\p{N}]/u.test(x) && !/\b(?:TODO|TBD|FIXME|TKTK)\b|\?{3}|\[NEEDS CLARIFICATION/i.test(x)
const normalized = x => x.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()
const values = x => Array.isArray(x) && x.length <= 500
const distinct = (list, valid) => values(list) && list.every(valid) && new Set(list).size === list.length
const observable = x => x !== null && x !== undefined && (typeof x !== 'string' || !x.length || text(x))
const effects = ['added', 'changed', 'retained', 'removed']

function fields(row, keys) {
  need(row && typeof row === 'object' && !Array.isArray(row), 'Expected a contract object')
  for (const key of Object.keys(row)) need(keys.includes(key), 'Unexpected field ' + key)
}

function byId(rows, keys, name) {
  need(values(rows), 'List up to 500 ' + name)
  const index = new Map()
  for (const row of rows) {
    fields(row, ['id', ...keys])
    need(id(row.id) && !index.has(row.id), 'Invalid or duplicate ID in ' + name)
    index.set(row.id, row)
  }
  return index
}

function read(file) {
  const stat = lstatSync(file)
  need(stat.isFile() && stat.nlink === 1 && stat.size <= 1024 * 1024, 'Use an unlinked JSON file up to 1 MiB')
  const raw = new TextDecoder('utf-8', { fatal:true }).decode(readFileSync(file))
  const data = JSON.parse(raw)
  // JSON.parse keeps only the last value of a duplicate key. Check the original tokens too.
  const stack = []
  for (const [token] of raw.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}\[\]]|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/gu)) {
    if (token === '{' || token === '[') stack.push(new Set())
    else if (token === '}' || token === ']') stack.pop()
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0,-1))
      need(!stack.at(-1).has(key), 'Duplicate JSON key')
      stack.at(-1).add(key)
    } else if (!token.startsWith('"')) {
      const value = Number(token)
      need(Number.isFinite(value) && !Object.is(value, -0) && (!Number.isInteger(value) || Number.isSafeInteger(value)),
        'Use a string for large numbers')
    }
    need(stack.length <= 32, 'Contract nesting exceeds 32 levels')
  }
  return data
}

function choices(decisions, gap) {
  const seen = new Map(), open = new Map(), active = new Set(), questions = []
  function visit(key) {
    if (open.has(key)) return open.get(key)
    const row = decisions.get(key)
    need(row && !active.has(key), 'Missing or cyclic decision ' + key)
    active.add(key)
    need(text(row.question) && distinct(row.after ?? [], id), 'Describe decision ' + key)
    const topic = normalized(row.question)
    if (seen.has(topic)) gap(key, 'Repeated decision question', seen.get(topic))
    seen.set(topic, key)
    const waiting = (row.after ?? []).filter(visit)
    const resolved = text(row.choice) && text(row.authority) && row.authority.length > 2
    if (!resolved || waiting.length) {
      gap(key, waiting.length ? 'Waiting on prior decisions' : 'Missing choice or decision reference', waiting)
      if (!waiting.length) questions.push({ id:key, question:row.question })
    }
    active.delete(key)
    open.set(key, !resolved || waiting.length > 0)
    return open.get(key)
  }
  for (const key of decisions.keys()) visit(key)
  return { open, questions }
}

function compare(rule, before, gap) {
  const { id:key, effect, expect, reason, migration } = rule
  if (!before) {
    if (effect !== 'added') gap(key, 'No baseline entry for ' + effect)
  } else if (effect === 'removed') {
    if (!text(reason) || !text(migration) || expect !== false || before.value === false)
      gap(key, 'Removal requires a reason, migration and an observable absence check')
  } else {
    const actual = same(before.value, expect) ? 'retained' : 'changed'
    if (effect !== actual) gap(key, 'Declared delta differs from the baseline', actual)
  }
}

function gateFor(rule, decision) {
  const check = { id:rule.check, layer:rule.layer, expect:rule.expect }
  if (decision) return { ...check, area:'policy', authority:decision.authority }
  if (rule.area) check.area = rule.area
  return check
}

function trace(root, board, rules, decisions, open, pin, probes, gap) {
  const all = pathsFor(board)
  const tasks = new Map(board.tasks.map(t => [t.id, t]))
  const final = board.tasks.at(-1)
  const coverage = new Map(), references = new Set(), writers = new Map()
  for (const task of board.tasks) {
    for (const file of task.writes) {
      if (!writers.has(file)) writers.set(file, [])
      writers.get(file).push(task.id)
    }
  }
  function ancestors(task) {
    if (coverage.has(task.id)) return coverage.get(task.id)
    const seen = new Set(), queue = [task.id]
    for (const name of queue) {
      if (seen.has(name)) continue
      seen.add(name)
      queue.push(...tasks.get(name).after)
    }
    coverage.set(task.id, seen)
    return seen
  }
  if (!board.complete) gap('mission', 'Mission is ' + board.status, board.changed)
  const missing = new Set()
  if (board.complete) {
    const now = sourceSnapshot(root, all, true)
    if (now.revision !== board.revision) gap('mission', 'Project changed during the comparison')
    for (const row of now.files) if (row.hash === null) missing.add(row.path)
  }
  if (!final.gate?.checks.some(check => same(check, pin))) gap(final.id, 'Final gate must pin this contract')
  for (const probe of probes) {
    const task = tasks.get(probe.task)
    const rule = rules.get(probe.id)
    if (!rule) continue
    if (task?.kind !== 'discover' || task.state !== 'done' ||
        !task.gate?.checks.some(check => same(check, probe.check))) {
      gap(probe.id, 'Missing or mismatched discovery evidence', probe.task)
      continue
    }
    const scope = new Set(inputs(task, all))
    for (const path of rule.impact) {
      if (!scope.has(path)) gap(probe.id, 'Impact outside discovery scope', path)
      for (const writer of writers.get(path) ?? []) {
        if (!ancestors(tasks.get(writer)).has(task.id))
          gap(probe.id, 'Baseline probe must precede the affected writer', writer)
      }
    }
    const verify = tasks.get(rule.verify)
    if (verify && !ancestors(verify).has(task.id)) gap(probe.id, 'Baseline probe not linked to verification')
    probe.revision = task.revision
    probe.historical = Boolean(task.historical)
  }
  for (const rule of rules.values()) {
    const key = rule.id, owner = tasks.get(rule.owner), verify = tasks.get(rule.verify)
    if (!owner) gap(key, 'Unknown owning task', rule.owner)
    if (rule.effect !== 'retained' && owner &&
        (owner.kind !== 'implement' || !owner.writes.some(file => rule.impact.includes(file))))
      gap(key, 'Implementation must own a declared impact path', owner.id)
    if (open.get(rule.policy) && owner && !owner.decisions?.includes(decisions.get(rule.policy).question))
      gap(key, 'Put the open question in the owning task decisions', owner.id)
    if (verify?.kind !== 'verify') {
      gap(key, 'Unknown or non-verifying task', rule.verify)
      continue
    }
    const prior = ancestors(verify)
    if (!prior.has(rule.owner)) gap(key, 'No dependency path from owner to verification', rule.owner)
    for (const control of rule.controls ?? []) {
      const guard = tasks.get(rules.get(control)?.verify)
      if (guard && !ancestors(guard).has(rule.owner)) gap(key, 'Control must follow the proposed change', control)
    }
    const scope = new Set(inputs(verify, all))
    for (const path of rule.impact) {
      if (!scope.has(path)) gap(key, 'Impact outside verification scope', path)
      if (missing.has(path) && rule.effect !== 'removed') gap(key, 'Missing impacted file', path)
      for (const writer of writers.get(path) ?? []) {
        if (!prior.has(writer)) gap(key, 'Verification does not follow affected writer', writer)
        references.add(writer + ':' + path)
      }
    }
    const check = verify.gate?.checks.find(c => c.id === rule.check)
    if (!same(check, gateFor(rule, decisions.get(rule.policy))))
      gap(key, 'Check value, layer, area or policy authority mismatch', rule.verify + '/' + rule.check)
    if (!verify.gate || verify.state !== 'done' || verify.historical || verify.matched !== verify.gate.checks.length)
      gap(key, 'Missing or stale observations', verify.id)
    references.add(verify.id + '/' + rule.check)
  }
  for (const task of tasks.values()) {
    for (const path of task.writes) {
      if (!references.has(task.id + ':' + path)) gap(task.id, 'Unmapped write', path)
    }
    for (const check of task.gate?.checks ?? []) {
      if (check.area === 'policy' && !references.has(task.id + '/' + check.id))
        gap(task.id, 'Unmapped policy check', check.id)
    }
  }
}

export function spec(contractFile, ...args) {
  need(contractFile && [0,2].includes(args.length) && args.every(Boolean), 'Usage: spec CONTRACT.json [ROOT RUN]')
  const data = read(contractFile)
  fields(data, ['version','baseline','decisions','rules'])
  need(data.version === 1, 'Use version 1')
  const baseline = byId(data.baseline, ['value','source','probe'], 'baseline observations')
  const decisions = byId(data.decisions, ['question','choice','authority','after'], 'decisions')
  const rules = byId(data.rules, ['actor','when','subject','effect','expect','owner','verify','check',
    'layer','impact','controls','policy','area','reason','migration'], 'rules')
  need(rules.size, 'List at least one rule')
  const gaps = [], scenarios = new Map(), checks = new Set(), used = new Set()
  let count = 0
  function gap(id, reason, detail) {
    if (++count <= 500) gaps.push({ id, reason, detail })
  }
  const { questions, open } = choices(decisions, gap)
  const pin = { id:'contract', layer:'artifact', expect:digest(data) }
  const delta = Object.fromEntries(effects.map(effect => [effect, []]))
  const mapping = [], probes = [], referencedOnly = []
  for (const row of baseline.values()) {
    need(text(row.source) && observable(row.value), 'Describe the observed baseline for ' + row.id)
    if (!rules.has(row.id)) gap(row.id, 'Baseline behavior has no disposition')
    if (row.probe !== undefined) {
      fields(row.probe, ['task','check','layer'])
      const { task, check, layer } = row.probe
      need(id(task) && id(check) && ['execution','state','ui'].includes(layer), 'Describe the baseline probe for ' + row.id)
      if (checks.has(task + '/' + check)) gap(row.id, 'Duplicate discovery check', check)
      checks.add(task + '/' + check)
      probes.push({id:row.id, task, check:{id:check, layer, expect:row.value}})
    } else referencedOnly.push(row.id)
  }
  for (const rule of rules.values()) {
    const { id:key, actor, when, subject, effect, expect, impact, owner, verify, check, layer, policy } = rule
    need([actor,when,subject].every(text) && observable(expect) && effects.includes(effect),
      'Specify an actor, trigger, observable subject, effect and expected value for ' + key)
    need([owner, verify, check].every(id) && check !== pin.id && ['execution','state','ui'].includes(layer),
      'Name owning and verifying tasks and an application check for ' + key)
    need(distinct(impact, p => Boolean(pathParts(p))) && impact.length && distinct(rule.controls ?? [], id),
      'List impact paths and distinct controls for ' + key)
    need(policy === null || decisions.has(policy), 'Use an explicit decision ID or null for ' + key)
    need(rule.area === undefined || (id(rule.area) && rule.area !== 'policy' && policy === null),
      'Use a single area or a policy decision for ' + key)
    if (policy) used.add(policy)
    if (open.get(policy)) gap(key, 'Unresolved policy', policy)
    const scenario = JSON.stringify([actor, when, subject].map(normalized))
    if (scenarios.has(scenario)) gap(key, 'Conflicting or duplicate scenario', scenarios.get(scenario))
    scenarios.set(scenario,key)
    if (checks.has(verify + '/' + check)) gap(key, 'Duplicate verification check', check)
    checks.add(verify + '/' + check)
    compare(rule, baseline.get(key), gap)
    if (effect !== 'retained' && baseline.size && !rule.controls?.length)
      gap(key, 'Link a retained control to this change')
    for (const control of rule.controls ?? []) {
      if (control === key || rules.get(control)?.effect !== 'retained')
        gap(key, 'Expected a separate retained control', control)
    }
    delta[effect].push(key)
    mapping.push({ id:key, owner, verify, check:gateFor(rule, decisions.get(policy)), impact,
      controls:rule.controls ?? [], policy })
  }
  const queue = [...used]
  for (const key of queue) {
    for (const parent of decisions.get(key).after ?? []) {
      if (!used.has(parent)) { used.add(parent); queue.push(parent) }
    }
  }
  for (const key of decisions.keys()) if (!used.has(key)) gap(key, 'Decision not linked to a rule')
  const board = args.length ? inspect(...args) : null
  if (board) trace(args[0], board, rules, decisions, open, pin, probes, gap)
  return { decision:count ? 'review' : board ? 'matched' : 'mapped', pin, delta, questions, mapping, probes, referencedOnly,
    ...(board ? { mission:{ status:board.status, revision:board.revision, planHash:board.planHash } } : {}),
    gaps, totalGaps:count, truncated:count > gaps.length,
    limits:['Only declared scenarios and selected paths are covered.',
      'The baseline, policy authority and meaning of each observation require independent review.'] }
}
