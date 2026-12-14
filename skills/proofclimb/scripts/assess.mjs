#!/usr/bin/env node
// Only assess executes a trusted adapter. The decision runner reads saved evidence with judgeLab.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual as equal } from 'node:util'

const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const count = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max
const label = s => typeof s === 'string' && s.length > 0 && s.length <= 128 && s === s.trim() && !/[\x00-\x1f]/.test(s)
const path = actions => Array.isArray(actions) && actions.length > 0 && actions.length <= 64 && actions.every(label)
const exits = { pass: 0, fail: 1, pending: 2 }
function need(ok, message) {
  if (!ok) throw new Error(message)
}
function read(file) {
  need(lstatSync(file, { throwIfNoEntry: false })?.isFile(), 'Expected a regular file at ' + file)
  return readFileSync(file)
}
const json = file => JSON.parse(read(file).toString('utf8').replace(/^\uFEFF/, ''))

export function validateLab(settings) {
  need(settings && typeof settings === 'object' && !Array.isArray(settings) &&
    Object.keys(settings).every(k => ['seed', 'corpusHash', 'mutants', 'adapterHash'].includes(k)),
    'Use seed, corpusHash, mutants and optional adapterHash in plan.lab')
  need(count(settings.seed, 0xffffffff), 'Use a 32-bit unsigned lab seed')
  need(hash(settings.corpusHash) && (!Object.hasOwn(settings, 'adapterHash') || hash(settings.adapterHash)),
    'Use lowercase SHA-256 lab hashes')
  const { mutants } = settings
  need(Array.isArray(mutants) && mutants.length <= 64 && Array.from(mutants).every(label) &&
    new Set(mutants).size === mutants.length, 'List distinct lab mutant names')
}

const difference = item => ['difference', 'unmet'].includes(item?.kind)
function failure(item) {
  if (!label(item?.field) || !path(item.path)) return false
  if (!difference(item)) return ['controls', 'properties'].includes(item.kind)
  // The lab compares values before hashing. JSON encodes -0 and 0 the same way.
  return [item.expectedHash, item.observedHash].every(h => h === null || hash(h)) &&
    (item.expectedHash !== null || item.observedHash !== null)
}

function checkResults(lab, required) {
  const { scenarios, transitions, failures, failureCount, differences, differenceCount, mutations: m } = lab
  need(count(scenarios, 768) && scenarios > 0 && count(transitions, scenarios * 64) && transitions >= scenarios &&
    hash(lab.observationHash), 'Expected a nonempty lab suite with observations')
  need(Array.isArray(lab.allowed) && lab.allowed.every(item => label(item?.field) && path(item.path)) &&
    count(failureCount, Number.MAX_SAFE_INTEGER) && count(differenceCount, failureCount) &&
    Array.isArray(failures) && failures.length === Math.min(failureCount, 50) && failures.every(failure) &&
    Array.isArray(differences) && differences.length === Math.min(differenceCount, 50) &&
    differences.every(item => difference(item) && failure(item)), 'Invalid lab failures or differences')
  const visible = failures.filter(difference)
  need(equal(visible, differences.slice(0, visible.length)) &&
    differenceCount - visible.length <= failureCount - failures.length, 'Lab differences disagree with failures')
  need(m?.invalid === 0 && Array.isArray(m.results) && m.results.length <= 64,
    'Invalid or missing lab mutation trials')
  const ids = new Set()
  let killed = 0
  for (const trial of m.results) {
    need(label(trial?.id) && !ids.has(trial.id), 'Invalid or duplicate lab mutant')
    ids.add(trial.id)
    if (trial.status === 'killed' && failure(trial)) killed++
    else need(trial.status === 'survived', 'Invalid lab mutant result')
  }
  need(m.killed === killed && m.survived === ids.size - killed && m.score === (ids.size ? killed / ids.size : null),
    'Lab mutation totals disagree with results')
  if (failureCount) {
    // A confirmed candidate failure stops the lab before any mutants are tried.
    const first = failures[0], example = lab.counterexample
    need(!ids.size && count(m.skipped, 64) && first.kind === example?.kind && first.field === example.field &&
      equal(first.path, example.original) && path(example.path) && example.path.length <= first.path.length &&
      example.path.at(-1) === first.path.at(-1) && count(example.attempts, 128) && count(example.skipped, example.attempts),
      'Incomplete lab failure evidence')
  } else {
    need(!Object.hasOwn(m, 'skipped') && !Object.hasOwn(lab, 'counterexample'), 'Incomplete lab suite')
    for (const name of required) need(ids.has(name), 'Missing required lab mutant ' + name)
  }
  need(transitions * (2 + (m.skipped ?? ids.size)) <= 100000, 'Lab report exceeds the suite budget')
  need(lab.decision === (failureCount || m.survived ? 'fail' : 'pass'), 'Lab decision disagrees with results')
}

export function judgeLab(folder, revision, settings) {
  validateLab(settings)
  need(lstatSync(folder).isDirectory(), 'Expected a regular evidence directory')
  const saved = json(join(folder, 'lab.json'))
  need(hash(revision) && saved?.revision === revision, 'Lab revision differs from the tested revision')
  const { adapterHash, lab } = saved
  need(hash(adapterHash) && (!settings.adapterHash || settings.adapterHash === adapterHash), 'Lab adapter hash mismatch')
  need(['pass', 'fail'].includes(lab?.decision), 'Lab assessment pending or missing')
  need(lab.scope === 'suite', 'Provide a full lab suite. A replay is insufficient.')
  need(lab.seed === settings.seed && lab.corpusHash === settings.corpusHash, 'Lab seed or corpus hash mismatch')
  checkResults(lab, settings.mutants)
  const { decision, seed, corpusHash, observationHash, scenarios, transitions, failureCount, mutations } = lab
  return { decision, seed, corpusHash, adapterHash, observationHash, scenarios, transitions, failureCount,
    killed: mutations.killed, survived: mutations.survived, skipped: mutations.skipped ?? 0 }
}

export async function assess(root, runDir, adapter) {
  const { sourceSnapshot } = await import('./run.mjs')
  root = resolve(root)
  runDir = resolve(runDir)
  adapter = resolve(adapter)
  need(extname(adapter) === '.mjs', 'Use a trusted .mjs lab adapter')
  function snapshot() {
    need(lstatSync(root).isDirectory() && lstatSync(runDir).isDirectory(), 'Expected regular ROOT and RUN directories')
    const project = realpathSync(root)
    const rel = relative(project, realpathSync(runDir))
    need(isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep), 'RUN must be outside the project')
    const scope = json(join(runDir, 'scope.json'))
    need(scope?.identity === digest(project), 'Different checkout. Verify the project and RUN.')
    need(hash(scope.revision) && Array.isArray(scope.files), 'Invalid lab project scope')
    const { revision } = sourceSnapshot(root, scope.files.map(f => f.path), true)
    return { scope, revision, adapterHash: digest(read(adapter)) }
  }
  const before = snapshot()
  const cli = fileURLToPath(new URL('lab.mjs', import.meta.url))
  const child = spawnSync(process.execPath, [cli, adapter], {
    shell: false, windowsHide: true, encoding: 'utf8', timeout: 40000, maxBuffer: 32 * 1024 * 1024
  })
  need(equal(before, snapshot()), 'Scope, source revision or lab adapter changed during assessment')
  need(!child.error && child.status !== null, 'Lab process failed or timed out')
  const lab = JSON.parse(child.stdout)
  need(Object.hasOwn(exits, lab?.decision) && child.status === exits[lab.decision], 'Invalid lab output')
  return { revision: before.revision, adapterHash: before.adapterHash, lab }
}

async function main() {
  try {
    need(process.argv.length === 5, 'Usage: node assess.mjs ROOT RUN TRUSTED_ADAPTER.mjs')
    const saved = await assess(...process.argv.slice(2))
    console.log(JSON.stringify(saved, null, 2))
    process.exitCode = exits[saved.lab.decision]
  } catch (error) {
    console.log(JSON.stringify({ decision: 'pending', reason: error.message }))
    process.exitCode = 2
  }
}

// Finish module evaluation before waiting on run.mjs, which imports judgeLab.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
