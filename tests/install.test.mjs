import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fingerprint } from '../skills/proofclimb/scripts/panel.mjs'

const cli = fileURLToPath(new URL('../install.mjs', import.meta.url))
const source = fileURLToPath(new URL('../skills/proofclimb/', import.meta.url))

test('install just the skill, respect a custom home and leave edits alone on retry', t => {
  const home = mkdtempSync(join(tmpdir(), 'proofclimb home '))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const exec = (...args) => spawnSync(process.execPath, [cli, ...args],
    { env: { ...process.env, CODEX_HOME: home }, encoding: 'utf8' })
  assert.equal(exec('--force').status, 2)
  assert.deepEqual(readdirSync(home), [])
  const result = exec()
  assert.equal(result.status, 0, result.stderr)
  const target = join(home, 'skills', 'proofclimb')
  assert.equal(fingerprint(target), fingerprint(source))
  const main = join(target, 'SKILL.md')
  writeFileSync(main, 'local edits')
  assert.equal(exec().status, 1)
  assert.equal(readFileSync(main, 'utf8'), 'local edits')
})
