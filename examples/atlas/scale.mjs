#!/usr/bin/env node
// Disposable scale check, intentionally outside the automatic test suite.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { atlas } from '../../skills/proofclimb/scripts/atlas.mjs'

const [option, raw, ...extra] = process.argv.slice(2)
if (option !== undefined && (option !== '--files' || !/^[1-9]\d*$/.test(raw) || +raw > 100000 || +raw < 3 || extra.length)) {
  console.error('Usage: node examples/atlas/scale.mjs [--files 3..100000]')
  process.exit(2)
}
const files = Number(raw ?? 4202)
const readers = files - 2
const folders = Math.min(1510, readers)
// Keep large optional runs under the default byte and relationship budgets.
const imports = Math.min(13, Math.floor(280000 / readers))
const padding = Math.min(8192, Math.floor(400 * 1024 * 1024 / readers))
const base = mkdtempSync(join(tmpdir(), 'proofclimb-atlas-'))
const root = join(base, 'app'), store = join(base, 'store')

function timed(action) {
  const start = performance.now()
  const result = action()
  return { result, ms: Math.round(performance.now() - start) }
}
function build(parsed) {
  const { result, ms } = timed(() => atlas('build', root, store))
  assert.equal(result.incomplete, false)
  assert.equal(result.scanned.files, files)
  assert.equal(result.counts.linked, readers * imports)
  assert.equal(result.parsed, parsed)
  assert.equal(result.reused, files - parsed)
  const { revision, scanned, counts, coverage, skipped, reused } = result
  return { ms, revision, scanned, counts, coverage, skipped, parsed, reused }
}

try {
  mkdirSync(root)
  for (let i = 0; i < folders; i++) mkdirSync(join(root, 'd' + i))
  const deep = 'dir/'.repeat(15)
  mkdirSync(join(root, deep), { recursive: true })
  const content = '// ' + 'Z'.repeat(615000) + '\nfunction deepDecl () {}'
  writeFileSync(join(root, deep, 'big.js'), content)
  writeFileSync(join(root, 'base.js'), 'export function fn() {}')
  const reader = 'import "../base.js"\n'.repeat(imports) + '// ' + 'A'.repeat(padding)
  for (let i = 0; i < readers; i++) writeFileSync(join(root, 'd' + (i % folders), 'app' + i + '.js'), reader)

  const cold = build(files)
  const unchanged = build(0)
  assert.equal(cold.revision, unchanged.revision)
  writeFileSync(join(root, 'base.js'), 'export function changed() {}')
  const { result: drift, ms: statusMs } = timed(() => atlas('status', root, store))
  assert.ok(drift.stale)
  assert.equal(drift.changes.changed, 1)
  const edited = build(1)
  assert.notEqual(cold.revision, edited.revision)
  const { result, ms: impactMs } = timed(() => atlas('impact', root, store, 'base.js', { limit: 10000 }))
  assert.equal(result.stale, false)
  assert.equal(result.dependents.length, Math.min(readers, 10000))
  assert.equal(result.truncated, readers > 10000)
  console.log(JSON.stringify({
    passed: true, node: process.version, platform: process.platform,
    fixture: { files, readers, importsPerReader: imports, directoryDepth: 15, largeFileBytes: Buffer.byteLength(content) },
    cold, unchanged, edited,
    drift: { detected: drift.stale, changed: drift.changes.changed, ms: statusMs },
    impact: { dependents: result.dependents.length, truncated: result.truncated, ms: impactMs },
    scope: 'Synthetic static imports. Timings include content hashes. Results vary with hardware, parser and filesystem caches.'
  }, null, 2))
} finally {
  rmSync(base, { recursive: true, force: true })
}
