#!/usr/bin/env node
// An opt-in lab for trusted, offline state-machine fixtures. Importing this module never loads an adapter.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual as equal } from 'node:util'

const label = s => typeof s === 'string' && s.length <= 128 && s.trim() === s && s.length && !/[\x00-\x1f]/.test(s)
const plain = v => v !== null && typeof v === 'object' &&
  (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)
const hash = v => createHash('sha256').update(JSON.stringify(v)).digest('hex')
const key = (path, field) => JSON.stringify([path, field])
const emptyScore = () => ({ killed: 0, survived: 0, invalid: 0, score: null, results: [] })
const pending = reason => ({ decision: 'pending', reason, scenarios: 0, differences: [], failures: [], mutations: emptyScore() })
class InputError extends Error {}
function need(ok, message) {
  if (!ok) throw new InputError(message)
}
function integer(n, low, high) {
  need(Number.isSafeInteger(n) && low <= n && n <= high, 'Expected an integer between ' + low + ' and ' + high)
  return n
}
function fields(obj, names) {
  need(plain(obj) && Object.keys(obj).every(k => names.includes(k)), 'Expected fields from ' + names.join(', '))
}

// Snapshot every response before advancing the machine. JSON loss (NaN, missing fields, calendar objects) is unsafe.
function snapshot(value, depth = 0) {
  need(depth <= 20, 'Observations must be shallow JSON values')
  if (value === null || ['boolean', 'string'].includes(typeof value) || Number.isFinite(value)) return value
  if (Array.isArray(value)) return Array.from(value, v => snapshot(v, depth + 1))
  need(plain(value) && !Object.getOwnPropertySymbols(value).length, 'Use plain JSON observations')
  return Object.fromEntries(Object.keys(value).sort().map(k => [k, snapshot(value[k], depth + 1)]))
}

function corpus(spec, options) {
  fields(spec, ['actions', 'enabled', 'examples', 'baseline', 'candidate', 'properties', 'controls', 'mutants',
    'expected', 'seed', 'runs', 'steps'])
  fields(options, ['seed', 'runs', 'steps', 'replay'])
  const pick = (name, fallback) => Object.hasOwn(options, name) ? options[name] :
    Object.hasOwn(spec, name) ? spec[name] : fallback
  const seed = integer(pick('seed', 2026), 0, 4294967295)
  const runs = integer(pick('runs', 40), 0, 512)
  const steps = integer(pick('steps', 8), 1, 64)
  const { actions, enabled, examples = [], expected = [] } = spec
  need(Array.isArray(actions) && actions.length > 0 && actions.length <= 128 && actions.every(label) &&
    new Set(actions).size === actions.length, 'List distinct action names')
  need(!Object.hasOwn(spec, 'enabled') || typeof enabled === 'function', 'Expected enabled(path)')
  for (const name of ['baseline', 'candidate']) need(typeof spec[name] === 'function', 'Provide a ' + name + ' factory')
  for (const name of ['properties', 'controls', 'mutants']) {
    if (!Object.hasOwn(spec, name)) continue
    const group = spec[name]
    need(plain(group) && Object.keys(group).length <= 64 &&
      Object.entries(group).every(([k, fn]) => label(k) && typeof fn === 'function'), 'Invalid ' + name + ' map')
  }
  need(Array.isArray(examples) && examples.length <= 128 && Array.isArray(expected) && expected.length <= 128,
    'Limit examples and expected changes to 128 each')
  let state = seed
  function index(bound) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor(state / 4294967296 * bound)
  }
  const choices = path => {
    if (!enabled) return actions
    const values = enabled([...path])
    need(Array.isArray(values) && values.every(a => actions.includes(a)) && new Set(values).size === values.length &&
      equal(values, enabled([...path])),
      'enabled(path) must return distinct declared actions')
    return values
  }
  const valid = path => Array.isArray(path) && path.length > 0 && path.length <= 64 &&
    path.every((a, i) => choices(path.slice(0, i)).includes(a))
  const exceptions = new Map()
  for (const target of expected) {
    fields(target, ['path', 'field', 'from', 'to'])
    const { path, field, from, to } = target
    need(valid(path) && label(field) && !exceptions.has(key(path, field)) && !equal(from, to),
      'Specify each intended change once at a valid path, with distinct from and to values')
    exceptions.set(key(path, field), { from: snapshot(from), to: snapshot(to) })
  }
  const paths = new Map()
  const add = path => {
    need(valid(path), 'Scenario contains an unavailable action or has an invalid length')
    paths.set(JSON.stringify(path), [...path])
  }
  if (Object.hasOwn(options, 'replay')) add(options.replay)
  else {
    examples.forEach(add)
    expected.forEach(t => add(t.path))
    for (let n = 0; n < runs; n++) {
      const path = []
      const length = 1 + index(steps)
      for (let i = 0; i < length; i++) {
        const available = choices(path)
        if (!available.length) break
        path.push(available[index(available.length)])
      }
      if (path.length) add(path)
    }
  }
  need(paths.size, 'No executable scenarios')
  const cases = [...paths.values()]
  const transitions = cases.reduce((n, path) => n + path.length, 0)
  need(transitions * (2 + Object.keys(spec.mutants ?? {}).length) <= 100000,
    'Reduce cases, steps or mutants to stay within the experiment budget')
  return { seed, cases, exceptions, valid, transitions }
}

async function execute(factory, path) {
  const step = await factory()
  need(typeof step === 'function', 'Each factory must return an action handler')
  const states = []
  for (const action of path) {
    const view = await step(action)
    need(plain(view) && Object.keys(view).length && Object.keys(view).every(label), 'Return a nonempty named observation')
    const copy = snapshot(view)
    need(JSON.stringify(copy).length <= 65536, 'Use compact observations')
    states.push(copy)
  }
  return states
}

async function measure(factory, path) {
  const first = await execute(factory, path)
  need(equal(first, await execute(factory, path)), 'Fresh runs disagree on the same path')
  return first
}

async function checkAll(group, before, after, path) {
  const broken = []
  for (const [name, test] of Object.entries(group ?? {})) {
    const invoke = () => test(structuredClone({ before, after, path }))
    const result = await invoke()
    need(typeof result === 'boolean' && result === await invoke(), 'Checks must return stable Booleans')
    if (!result) broken.push(name)
  }
  return broken
}

async function invalidOriginal(spec, states, path) {
  for (let i = 0; i < path.length; i++) {
    const prefix = path.slice(0, i + 1)
    for (const t of spec.expected ?? []) if (equal(t.path, prefix) && !equal(states[i][t.field], t.from))
      return { reason: 'Original observation does not match the intended change', field: t.field, path: prefix }
    const invalid = await checkAll(spec.controls, states[i], states[i], prefix)
    if (invalid.length) return { reason: 'Original control failed', control: invalid[0], path: prefix }
  }
}

async function compare(spec, exceptions, path, original, candidate) {
  const failures = [], allowed = []
  for (let i = 0; i < path.length; i++) {
    const prefix = path.slice(0, i + 1)
    const before = original[i], after = candidate[i]
    const expected = { ...before }
    for (const field of Object.keys(before)) {
      const change = exceptions.get(key(prefix, field))
      if (!change) continue
      need(equal(before[field], change.from), 'Intended change disagrees with the original observation')
      expected[field] = change.to
      if (equal(change.to, after[field])) allowed.push({ field, path: prefix })
    }
    for (const field of new Set([...Object.keys(expected), ...Object.keys(after)])) {
      if (!equal(expected[field], after[field])) failures.push({
        kind: exceptions.has(key(prefix, field)) ? 'unmet' : 'difference', field, path: prefix,
        expectedHash: Object.hasOwn(expected, field) ? hash(expected[field]) : null,
        observedHash: Object.hasOwn(after, field) ? hash(after[field]) : null
      })
    }
    for (const group of ['controls', 'properties']) {
      for (const field of await checkAll(spec[group], before, after, prefix))
        failures.push({ kind: group, field, path: prefix })
    }
  }
  return { failures, allowed }
}

// Delete contiguous chunks, then single actions. Keep the same rule and triggering action.
async function shrink(spec, suite, failure) {
  let path = failure.path, attempts = 0, skipped = 0
  for (let size = Math.floor(path.length / 2); size > 0 && attempts < 128; size = Math.floor(size / 2)) {
    for (let start = 0; start + size < path.length && attempts < 128;) {
      const shorter = path.slice(0, start).concat(path.slice(start + size))
      attempts++
      start++
      if (!suite.valid(shorter)) continue
      try {
        const old = await measure(spec.baseline, shorter)
        if (await invalidOriginal(spec, old, shorter)) continue
        const next = await measure(spec.candidate, shorter)
        const result = await compare(spec, suite.exceptions, shorter, old, next)
        const first = result.failures[0]
        if (first?.kind === failure.kind && first.field === failure.field && first.path.length === shorter.length) {
          path = shorter
          start = 0
        }
      } catch { skipped++ } // A failed reduction cannot erase the confirmed original failure.
    }
  }
  return { kind: failure.kind, field: failure.field, original: failure.path, path, attempts, skipped }
}

export async function runLab(spec, options = {}) {
  try {
    const suite = corpus(spec, options)
    const { seed, cases, exceptions, transitions } = suite
    const report = { decision: 'pass', scope: options.replay ? 'replay' : 'suite', seed, scenarios: cases.length,
      transitions, corpusHash: hash(cases), allowed: [], differences: [], failures: [], mutations: emptyScore() }
    const originals = []
    let bytes = 0
    for (const path of cases) {
      const states = await measure(spec.baseline, path)
      bytes += Buffer.byteLength(JSON.stringify(states))
      need(bytes <= 32 * 1024 * 1024, 'Reduce the baseline below 32 MiB')
      const invalid = await invalidOriginal(spec, states, path)
      if (invalid) return { ...report, decision: 'pending', ...invalid }
      originals.push(states)
    }
    const seen = new Set()
    report.failureCount = 0
    report.differenceCount = 0
    const observations = createHash('sha256')
    for (const [index, path] of cases.entries()) {
      const next = await measure(spec.candidate, path)
      observations.update(JSON.stringify([path, originals[index], next]))
      const { failures, allowed } = await compare(spec, exceptions, path, originals[index], next)
      for (const item of [...failures, ...allowed]) {
        const id = hash(item)
        if (seen.has(id)) continue
        seen.add(id)
        if (!item.kind) report.allowed.push(item)
        else {
          if (++report.failureCount <= 50) report.failures.push(item)
          if (['unmet', 'difference'].includes(item.kind) && ++report.differenceCount <= 50) report.differences.push(item)
        }
      }
    }
    report.observationHash = observations.digest('hex')
    if (report.failures.length) {
      report.decision = 'fail'
      report.counterexample = await shrink(spec, suite, report.failures[0])
      report.mutations.skipped = Object.keys(spec.mutants ?? {}).length
      return report
    }
    // Require a clean unmutated suite. A broken adapter or unstable output never counts as a kill.
    const m = report.mutations
    for (const [id, factory] of Object.entries(spec.mutants ?? {})) {
      let found
      try {
        for (const [index, path] of cases.entries()) {
          const changed = await measure(factory, path)
          const { failures } = await compare(spec, exceptions, path, originals[index], changed)
          if (failures.length) {
            found = { id, status: 'killed', ...failures[0] }
            break
          }
        }
        if (!found) found = { id, status: 'survived' }
      } catch {
        found = { id, status: 'invalid' }
      }
      m[found.status]++
      m.results.push(found)
    }
    if (m.killed + m.survived) m.score = m.killed / (m.killed + m.survived)
    if (m.survived) report.decision = 'fail'
    else if (m.invalid) report.decision = 'pending'
    return report
  } catch (error) {
    return pending(error instanceof InputError ? error.message : 'Adapter failed. Inspect the trusted fixture in isolation.')
  }
}

function cli([name, ...args]) {
  need(name && extname(name) === '.mjs' && lstatSync(name).isFile(),
    'Usage: node lab.mjs ADAPTER.mjs [--seed N] [--runs N] [--steps N] [--replay FILE.json]')
  const options = {}
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i].slice(2), value = args[i + 1]
    need(['--seed', '--runs', '--steps', '--replay'].includes(args[i]) && value && !Object.hasOwn(options, flag),
      'Pass a value for each supported option once')
    if (flag === 'replay') {
      const stat = lstatSync(value)
      need(stat.isFile() && stat.size <= 1024 * 1024, 'Replay needs a local scenario or report')
      const replay = JSON.parse(readFileSync(value, 'utf8').replace(/^\uFEFF/, ''))
      options.replay = Array.isArray(replay) ? replay : replay?.counterexample?.path
      need(Array.isArray(options.replay), 'Expected a path or a report with a counterexample')
    } else {
      need(/^\d+$/.test(value), 'Use integer options')
      options[flag] = Number(value)
    }
  }
  const scratch = mkdtempSync(join(tmpdir(), 'proofclimb-lab-'))
  try {
    const worker = fileURLToPath(new URL('lab-worker.mjs', import.meta.url))
    const result = spawnSync(process.execPath, [worker], {
      input: JSON.stringify({ adapter: pathToFileURL(resolve(name)).href, options }),
      cwd: scratch, windowsHide: true, encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024,
      env: { TEMP: scratch, TMP: scratch, TMPDIR: scratch, ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) }
    })
    need(result.status === 0 && !result.error, 'Adapter failed, exceeded 30 seconds or produced excessive output')
    const report = JSON.parse(result.stdout)
    need(['pass', 'fail', 'pending'].includes(report.decision), 'Invalid lab output')
    return report
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let report
  try { report = cli(process.argv.slice(2)) }
  catch (err) { report = pending(err instanceof InputError ? err.message : 'Check adapter, options and replay file') }
  console.log(JSON.stringify(report, null, 2))
  process.exitCode = { pass: 0, fail: 1, pending: 2 }[report.decision]
}
