#!/usr/bin/env node
// Evaluate saved observations only. This module never invokes repository commands or touches source files.
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { assessPanel, fingerprint } from './panel.mjs'
import { trace, validateProof } from './trace.mjs'
import { contractFor, coverage, deviations } from './coverage.mjs'
import { validateLab, judgeLab } from './assess.mjs'

function need(ok, reason) {
  if (!ok) throw new Error(reason)
}

// Hash explicit paths only. A missing file (for example, a planned addition) is part of the state.
export function sourceSnapshot(root, paths, allowMissing = false) {
  need(root && paths.length && lstatSync(root).isDirectory(), 'Use revision ROOT FILE [FILE ...]')
  const hash = createHash('sha256')
  const files = []
  const names = paths.map(p => relative(root, resolve(root, p)))
  let present = 0
  for (const name of [...new Set(names)].sort()) {
    const parts = name.split(sep)
    need(name && !isAbsolute(name) && parts[0] !== '..', 'Files must stay under the selected root')
    let file = root, stat
    for (const part of parts) {
      file = join(file, part)
      stat = lstatSync(file, { throwIfNoEntry: false })
      if (!stat) break
      need(!stat.isSymbolicLink(), 'Use regular files without links')
    }
    need(!stat || stat.isFile(), 'Specify individual source files')
    const path = parts.join('/')
    hash.update(JSON.stringify([path, stat?.size ?? null]))
    const entry = { path, hash: null }
    if (stat) {
      const bytes = readFileSync(file)
      need(bytes.length === stat.size, 'Source changed while reading ' + path)
      entry.hash = createHash('sha256').update(bytes).digest('hex')
      hash.update(bytes)
      present++
    }
    files.push(entry)
  }
  need(allowMissing || present, 'No selected source file exists')
  return { revision: hash.digest('hex'), files }
}

function json(file) {
  need(lstatSync(file).isFile(), 'Expected a regular file at ' + file)
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
}
function fields(object, allowed) {
  need(object && typeof object === 'object' && !Array.isArray(object), 'Expected an object')
  for (const name of Object.keys(object)) need(allowed.includes(name), 'Unexpected field ' + name)
}
function validPlan(plan) {
  fields(plan, ['objective', 'budget', 'goals', 'guards', 'metric', 'panel', 'proof', 'coverage', 'lab'])
  if (plan.lab !== undefined) validateLab(plan.lab)
  need(plan.coverage === undefined || plan.coverage === true, 'Set coverage to true or omit it')
  need(typeof plan.objective === 'string' && plan.objective.trim(), 'Describe the objective')
  need(Number.isSafeInteger(plan.budget) && plan.budget >= 1, 'Provide a positive round budget')
  need(Array.isArray(plan.goals) && Array.isArray(plan.guards), 'List goals and guards')
  const names = [...plan.goals, ...plan.guards]
  if (plan.proof !== undefined) validateProof(plan.proof, names)
  need(names.every(n => typeof n === 'string' && n.trim()) && new Set(names).size === names.length,
    'Each check needs a distinct name')
  need(plan.panel === undefined || typeof plan.panel === 'boolean', 'panel must be a boolean')
  need(plan.goals.length || plan.metric || plan.panel, 'Specify a goal, metric or panel')
  if (plan.metric !== undefined) {
    const m = plan.metric
    fields(m, ['name', 'direction', 'target', 'tolerance'])
    need(typeof m.name === 'string' && m.name.trim() && ['min', 'max'].includes(m.direction) &&
      Number.isFinite(m.target) && Number.isFinite(m.tolerance) && m.tolerance >= 0, 'Invalid metric')
  }
}

function measure(metric, folder, baseline) {
  const samples = json(join(folder, 'samples.json'))
  need(Array.isArray(samples) && samples.length >= 3 && samples.length % 2 === 1 &&
    samples.every(Number.isFinite), 'Use an odd number of at least three finite measurements')
  need(!baseline || samples.length === baseline.count, 'Sample count changed')
  samples.sort((a, b) => a - b)
  const value = samples[Math.floor(samples.length / 2)]
  const range = samples.at(-1) - samples[0]
  const noise = baseline?.noise ?? Math.max(metric.tolerance, range)
  need(Number.isFinite(noise) && range <= noise, 'Measurements unstable relative to baseline')
  const reached = metric.direction === 'min' ? value <= metric.target : value >= metric.target
  return { value, noise, count: samples.length, reached }
}

function evaluate(root, plan, history, domain, id, base, revision) {
  const initial = history.length === 0
  const kept = history.findLast(item => item.decision !== 'reject')
  need(id === String(history.length), 'Expected round ' + history.length)
  need(base === (kept?.id ?? '-'), 'Compare to the last kept round ' + (kept?.id ?? '-'))
  need(typeof revision === 'string' && revision.trim() && revision !== kept?.revision, 'Identify a distinct tested revision')
  const folder = join(root, id)
  const evidence = fingerprint(folder)
  const keys = [...plan.goals, ...plan.guards]
  const checksPath = join(folder, 'checks.json')
  const report = plan.proof && trace(root, id, revision, plan.proof)
  if (report) {
    const gaps = report.claims.filter(c => c.result === null)
    need(report.complete, 'Unresolved evidence: ' + gaps.map(c => c.check + ' (' + c.required + ', ' + c.state + ')').join(', '))
    if (existsSync(checksPath)) need(isDeepStrictEqual(report.checks, json(checksPath)),
      'checks.json disagrees with the observations')
  }
  const checks = report ? report.checks : keys.length ? json(checksPath) : {}
  fields(checks, keys)
  for (const name of keys) {
    need(Object.hasOwn(checks, name) && typeof checks[name] === 'boolean', 'Missing or inconclusive check ' + name)
  }
  const failedGuards = plan.guards.filter(k => !checks[k])
  const failedGoals = plan.goals.filter(k => !checks[k])
  need(!initial || !failedGuards.length, 'Baseline guards failed: ' + failedGuards.join(', '))
  const entry = { id, base, revision, evidence, failedGuards, failedGoals }
  if (report) entry.trace = report.digest
  const reasons = []
  if (plan.lab && !initial) {
    entry.lab = judgeLab(folder,revision,plan.lab)
    if (entry.lab.decision === 'fail') reasons.push('lab regression')
  }
  if (domain) {
    const result = coverage(root, id, revision, domain)
    need(result.decision === 'covered', 'Relationship coverage pending. Inspect coverage for round ' + id +
      ' (' + result.covered + '/' + result.required + ', ' + result.outstanding.length +
      ' unreviewed, ' + result.questions.length + ' open questions)')
    const mismatches = deviations(domain, initial ? result : coverage(root, '0', history[0].revision, domain), result)
    entry.coverage = { digest: result.digest, covered: result.covered, required: result.required, mismatches }
    if (!initial && mismatches.length) reasons.push('unexpected relationship outcome')
  }
  if (!initial) {
    if (failedGuards.length) reasons.push('regression')
    if (failedGoals.length) reasons.push('unmet goal')
  }
  if (plan.metric) {
    const metric = entry.metric = measure(plan.metric, folder, history[0]?.metric)
    if (!initial) {
      const delta = (metric.value - kept.metric.value) * (plan.metric.direction === 'min' ? -1 : 1)
      need(Number.isFinite(delta), 'Invalid measurement change')
      if (delta <= metric.noise) reasons.push('no gain beyond noise')
    }
  }
  if (plan.panel && !reasons.length) {
    const p = assessPanel(join(root, 'panel'), id)
    need(p.decision !== 'pending', p.reason ?? 'Waiting for the independent panel')
    need(initial ? p.decision === 'baseline' : ['keep', 'reject'].includes(p.decision), 'Invalid panel phase')
    need(p.round === id && p.evidence === evidence && p.contract && typeof p.targetMet === 'boolean',
      'Incomplete panel or a different evidence packet')
    if (!initial) {
      need(p.kept === base && p.keptEvidence === kept.evidence && p.contract === kept.panel.contract,
        'Panel changed or used the wrong reference')
    }
    entry.panel = p
    if (p.decision === 'reject') reasons.push('panel rejected')
  }
  need(fingerprint(folder) === evidence, 'Evidence changed during assessment')
  const decision = initial ? 'baseline' : reasons.length ? 'reject' : 'keep'
  const targetMet = decision !== 'reject' && !failedGoals.length && !entry.coverage?.mismatches.length &&
    (entry.metric?.reached ?? true) && (entry.panel?.targetMet ?? true)
  return { ...entry, decision, reasons, targetMet }
}

function progress(history, budget) {
  const kept = history.findLast(r => r.decision !== 'reject')
  const losses = kept ? history.length - 1 - Number(kept.id) : 0
  const remaining = budget - Math.max(0, history.length - 1)
  const phase = kept?.targetMet ? 'complete' : losses >= 2 ? 'pause' :
    remaining === 0 ? 'budget' : 'active'
  return { phase, kept: kept?.id ?? null, keptRevision: kept?.revision ?? null, losses, remaining, next: history.length }
}

// Replay all prior decisions so changing a contract, packet or verdict cannot silently move the baseline.
export function run(action, root, ...args) {
  try {
    if (action === 'revision') return { revision: sourceSnapshot(root, args).revision }
    need(['check', 'record', 'status'].includes(action) && root && args.length === (action === 'status' ? 0 : 3),
      'Usage: node run.mjs revision ROOT FILE ... | status RUN | check|record RUN ID BASE REVISION')
    root = resolve(root)
    need(lstatSync(root).isDirectory(), 'Expected a run directory')
    const plan = json(join(root, 'plan.json'))
    validPlan(plan)
    const scoped = existsSync(join(root, 'scope.json')) ? json(join(root, 'scope.json')) : undefined
    need(!plan.lab || scoped, 'Use a scoped run for lab evidence')
    if (scoped !== undefined) {
      need(plan.proof, 'Scoped runs require proof for all named checks. Use an unscoped run for a pure metric or panel.')
      need(scoped && /^[a-f0-9]{64}$/.test(scoped.revision), 'Invalid scope revision')
      if (action !== 'status' && args[0] === '0') need(scoped.revision === args[2], 'Baseline revision does not match the initial scope')
    }
    const domain = contractFor(root)
    need(!plan.coverage || domain, 'Provide coverage.json before recording a relationship-sensitive run')
    const settings = scoped ? { plan, scoped } : plan
    const contract = createHash('sha256').update(JSON.stringify(domain ? [settings, domain.digest] : settings)).digest('hex')
    const log = join(root, 'log')
    const history = []
    if (existsSync(log)) {
      need(lstatSync(log).isDirectory(), 'Expected a regular log directory')
      const files = readdirSync(log).filter(name => name.endsWith('.json'))
      for (let i = 0; i < files.length; i++) {
        const saved = json(join(log, i + '.json'))
        need(saved.contract === contract, 'Plan changed since baseline or scoped files or relationship contract changed')
        need(progress(history, plan.budget).phase === 'active', 'Unexpected record after stop')
        const replay = evaluate(root, plan, history, domain, saved.id, saved.base, saved.revision)
        need(isDeepStrictEqual(saved, { contract, ...replay }), 'Historical evidence or verdict changed for round ' + i)
        history.push(replay)
      }
    }
    const current = progress(history, plan.budget)
    if (action === 'status') return { decision: 'status', ...current, last: history.at(-1) ?? null }
    need(current.phase === 'active', 'Run stopped: ' + current.phase)
    const item = evaluate(root, plan, history, domain, ...args)
    if (action === 'record') {
      if (!existsSync(log)) mkdirSync(log)
      writeFileSync(join(log, item.id + '.json'), JSON.stringify({ contract, ...item }, null, 2) + '\n', { flag: 'wx' })
    }
    return { ...item, recorded: action === 'record', ...progress([...history, item], plan.budget) }
  } catch (error) {
    return { decision: 'pending', recorded: false, reason: error.message }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = run(...process.argv.slice(2))
  console.log(JSON.stringify(result, null, 2))
  process.exitCode = result.decision === 'pending' ? 2 : result.decision === 'reject' ? 1 : 0
}
