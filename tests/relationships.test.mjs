import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('library transfer needs every desk, phase and surface, even when a model predicts the missing count', () => {
  const demo = fileURLToPath(new URL('../examples/relationships/demo.mjs', import.meta.url))
  const result = spawnSync(process.execPath, [demo], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  assert.match(result.stdout, /Missing\s+17\/18 pending/)
  assert.match(result.stdout, /Model\s+17\/18 pending/)
  assert.match(result.stdout, /Execution\s+18\/18 covered/)
  assert.match(result.stdout, /East issued 0 at the move and 1 after the next checkout/)
})
