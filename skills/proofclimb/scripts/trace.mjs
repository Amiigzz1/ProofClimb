#!/usr/bin/env node
// Read a claim ledger without running project code. Only the agreed observation layer decides each claim.
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

export const layers = new Set(['source', 'config', 'ui', 'execution', 'state', 'artifact'])
const label = s => typeof s === 'string' && s.trim() === s && s.length > 0
function requireThat(ok, message) {
  if (!ok) throw new Error(message)
}
function load(path) {
  requireThat(lstatSync(path).isFile(), 'Expected a regular JSON file')
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
}

export function validateProof(proof, names) {
  requireThat(proof && typeof proof === 'object' && !Array.isArray(proof) &&
    Object.keys(proof).length > 0, 'Declare the required evidence layer for each check')
  if (names) requireThat(isDeepStrictEqual(Object.keys(proof).sort(), [...names].sort()),
    'Proof keys must match all goals and guards')
  for (const [name, layer] of Object.entries(proof)) {
    requireThat(label(name) && layers.has(layer), 'Invalid claim or evidence layer for ' + name)
  }
}

export function validateFile(dir, file) {
  requireThat(label(file) && !/[\\:\x00-\x1f]/.test(file) && file.toLowerCase() !== 'checks.json',
    'Use a relative evidence path other than checks.json')
  const parts = file.split('/')
  for (const part of parts) {
    requireThat(part && part !== '.' && part !== '..' && !/[. ]$/.test(part), 'Invalid evidence path')
    dir = join(dir, part)
    const stat = lstatSync(dir)
    requireThat(!stat.isSymbolicLink(), 'Linked evidence is unsupported')
  }
  const item = lstatSync(dir)
  requireThat(item.isFile() && item.size > 0, 'Missing or empty observation file ' + file)
}

export function trace(root, id, revision, proof) {
  requireThat(label(id) && /^[a-zA-Z0-9_-]+$/.test(id) && label(revision), 'Expected an ID and revision')
  validateProof(proof)
  const folder = join(root, id)
  const privateDir = join(root, 'traces')
  for (const path of [root, folder, privateDir]) requireThat(lstatSync(path).isDirectory(), 'Expected a regular directory')
  const record = load(join(privateDir, id + '.json'))
  requireThat(record.revision === revision, 'Observation revision differs from the tested revision')
  requireThat(Array.isArray(record.observations), 'Provide an observations array')
  const byCheck = new Map(Object.keys(proof).map(name => [name, []]))
  for (const item of record.observations) {
    requireThat(item && byCheck.has(item.check) && (layers.has(item.layer) || item.layer === 'model') &&
      (item.result === null || typeof item.result === 'boolean'), 'Invalid observation or undeclared check')
    if (item.result !== null || item.file !== null) validateFile(folder, item.file)
    byCheck.get(item.check).push(item)
  }
  const claims = []
  for (const [check, rows] of byCheck) {
    const required = proof[check]
    const matching = rows.filter(x => x.layer === required)
    const values = new Set(matching.map(x => x.result))
    const state = !matching.length ? 'missing' : values.has(true) && values.has(false) ? 'conflict' :
      values.has(null) ? 'inconclusive' : values.has(true) ? 'pass' : 'fail'
    const result = state === 'pass' ? true : state === 'fail' ? false : null
    claims.push({ check, required, state, result, observed: [...new Set(rows.map(x => x.layer))],
      files: matching.map(x => x.file).filter(Boolean) })
  }
  const checks = Object.fromEntries(claims.map(x => [x.check, x.result]))
  const digest = createHash('sha256').update(JSON.stringify(record)).digest('hex')
  return { complete: claims.every(x => x.result !== null), checks, claims, digest }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [root, id, revision] = process.argv.slice(2)
    requireThat(process.argv.length === 5, 'Usage: node trace.mjs RUN ID REVISION')
    const report = trace(root, id, revision, load(join(root, 'plan.json')).proof)
    console.log(JSON.stringify(report, null, 2))
    process.exitCode = !report.complete ? 2 : report.claims.some(x => x.result === false) ? 1 : 0
  } catch (error) {
    console.log(JSON.stringify({ complete: false, reason: error.message }))
    process.exitCode = 2
  }
}
