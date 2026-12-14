import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const demo = fileURLToPath(new URL('../examples/spec/demo.mjs', import.meta.url))

test('offline contract demo measures the old and new app, then catches a later broken reader', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'spec demo caller '))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  // Neither an unrelated caller nor its configured mission store should receive demo records.
  writeFileSync(join(cwd, 'contract.json'), 'unrelated caller file')
  const result = JSON.parse(execFileSync(process.execPath, [demo], {
    cwd, env: { ...process.env, CODEX_HOME: cwd, TMPDIR: cwd, TEMP: cwd, TMP: cwd },
    encoding: 'utf8', timeout: 30000, windowsHide: true
  }))
  assert.deepEqual(readdirSync(cwd), ['contract.json'])
  assert.deepEqual(result.waves, [['baseline'], ['deliver'], ['handoff']])
  assert.deepEqual(result.readers, ['export.mjs', 'observe.mjs'])
  assert.equal(result.probes, 6)
  assert.equal(result.decision, 'matched')
  assert.deepEqual(result.changed, ['routing', 'next'])
  assert.deepEqual(result.retained, ['receipt', 'export', 'rejection', 'retry'])
  assert.deepEqual(result.before, {
    destination: 'East', issued: 'East', delayed: 'East', unchanged: 'East', once: 1, separate: 1
  })
  assert.deepEqual(result.after, { ...result.before, destination: 'West', separate: 2 })
  assert.deepEqual(result.regression, {
    decision: 'review', changed: ['receipt.mjs'], issued: 'West', delayed: 'West'
  })
})
