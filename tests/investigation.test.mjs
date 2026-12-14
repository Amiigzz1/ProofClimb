import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('the offline investigation demo completes through the real CLI', () => {
  const demo = fileURLToPath(new URL('../examples/investigation/demo.mjs', import.meta.url))
  const result = spawnSync(process.execPath, [demo], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  assert.match(result.stdout, /Kept round 1.*Persistence fail → pass.*Other draft pass → pass/)
})
