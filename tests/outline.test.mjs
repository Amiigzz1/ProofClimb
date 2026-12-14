import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { plan } from '../skills/proofclimb/scripts/plan.mjs'
import { inventory } from '../skills/proofclimb/scripts/tools.mjs'

const cli = fileURLToPath(new URL('../skills/proofclimb/scripts/hc.mjs', import.meta.url))
function outline(t, focus, files) {
  const base = mkdtempSync(join(tmpdir(), 'proofclimb outline '))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = join(base, 'project')
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), body)
  }
  const before = readdirSync(root, { recursive: true }).sort()
  const result = spawnSync(process.execPath, [cli, 'outline', root, focus], { cwd: root, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.deepEqual(readdirSync(root, { recursive: true }).sort(), before)
  for (const [file, body] of Object.entries(files)) assert.equal(readFileSync(join(root, file), 'utf8'), body)
  assert.doesNotMatch(result.stdout, /DO_NOT_EXECUTE|PRIVATE_BODY/)
  return { root, run: join(base, 'RUN'), report: JSON.parse(result.stdout) }
}

test('outline finds the owning package and cross-package consumers, then yields a discovery-first plan', t => {
  const { root, run, report } = outline(t, './apps/web/src/core.ts', {
    'package.json': '{"workspaces":["apps/*"]}', 'pnpm-lock.yaml': '',
    'apps/web/package.json': '{"scripts":{"test":"DO_NOT_EXECUTE"}}',
    'apps/web/src/core.ts': 'export const allow = false // PRIVATE_BODY',
    'apps/web/src/app.ts': "export { allow } from './core.js'",
    'apps/web/tests/core.spec.ts': "import '../src/core'",
    'apps/admin/package.json': '{}',
    'apps/admin/main.js': "import { allow } from '../web/src/app'",
    'apps/admin/main.spec.ts': "import './main'",
    'apps/admin/core.ts': 'export const other = true',
    'apps/admin/other.spec.ts': "import './core'",
  })
  assert.equal(report.focus, 'apps/web/src/core.ts')
  assert.deepEqual(report.workspaces, inventory(root).workspaces.filter(w => w.directory === 'apps/web'))
  assert.equal(report.workspaces[0].manager, 'pnpm')
  assert.deepEqual(report.consumers.sort(), ['apps/admin/main.js', 'apps/web/src/app.ts'])
  assert.deepEqual(report.tests.sort(), ['apps/admin/main.spec.ts', 'apps/web/tests/core.spec.ts'])
  assert.equal(report.incomplete, false)
  mkdirSync(run)
  writeFileSync(join(run, 'tasks.json'), JSON.stringify(report.draft))
  const board = plan(run)
  assert.deepEqual(new Set(board.tasks.map(task => task.kind)), new Set(['discover', 'implement', 'verify']))
  for (const task of board.tasks) assert.equal(task.state, task.kind === 'discover' ? 'ready' : 'blocked')
  assert.deepEqual(board.tasks.find(task => task.kind === 'implement').writes, [report.focus])
  for (const path of report.tests) {
    assert.ok(board.tasks.some(task => task.kind === 'verify' && task.accept.includes(path)))
  }
})

test('outline keeps colocated Python manifests and traces a test through an import', t => {
  const { report } = outline(t, 'a/rules.py', {
    'package.json': '{}', 'a/pyproject.toml': '', 'a/requirements.txt': '',
    'a/rules.py': 'def check(): pass', 'a/view.py': 'from .rules import check',
    'tests/test_api.py': 'import a.view',
  })
  assert.deepEqual(report.workspaces.map(w => w.file).sort(), ['a/pyproject.toml', 'a/requirements.txt'])
  assert.deepEqual(report.consumers, ['a/view.py'])
  assert.deepEqual(report.tests, ['tests/test_api.py'])
})

test('outline flags unsupported resolution instead of treating an empty graph as complete', t => {
  const { report } = outline(t, 'main.go', { 'go.mod': 'module example', 'main.go': 'package main' })
  assert.deepEqual(report.consumers, [])
  assert.deepEqual(report.tests, [])
  assert.equal(report.incomplete, true)
  assert.match(report.warnings.join(' '), /resolver|unsupported|literal search/i)
})
