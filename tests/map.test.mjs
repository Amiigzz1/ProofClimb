import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../skills/proofclimb/scripts/map.mjs', import.meta.url))
function fixture(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'proofclimb-map-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const [file, body] of Object.entries(files)) {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, body)
  }
  return root
}
function run(root, ...args) {
  return spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' })
}
function map(root) {
  const output = run(root)
  assert.equal(output.status, 0, output.stderr)
  return JSON.parse(output.stdout)
}

test('mixed projects retain scoped hints without running scripts or disclosing their values', t => {
  const root = fixture(t, {
    'package.json': JSON.stringify({ workspaces: ['apps/*'], scripts: {
      build: 'echo should-never-print > executed', 'test:ci': 'should-never-print', deploy: 'should-never-print',
    } }),
    'pnpm-lock.yaml': '', 'AGENTS.md': '', '.github/workflows/check.yml': '',
    'apps/web/package.json': JSON.stringify({ scripts: { typecheck: 'should-never-print' } }),
    'apps/web/pages/settings.tsx': '', 'apps/web/settings.test.ts': '',
    'apps/api/pyproject.toml': '', 'apps/api/uv.lock': '', 'apps/api/roles.py': '',
    'apps/api/migrations/001.sql': '', 'lib/Cargo.toml': '', 'core/go.mod': '', 'core/Core.csproj': '',
    'apps/web/node_modules/vendor/package.json': '{}', 'dist/index.html': '',
    'apps/api/.env': '', 'secrets/policy.json': '', 'apps/api/private.key': '',
  })
  const before = readdirSync(root, { recursive: true })
  const report = map(root)
  assert.equal(report.incomplete, false)
  assert.deepEqual(report.workspaces, ['package.json'])
  assert.deepEqual(report.lockfiles, ['pnpm-lock.yaml', 'apps/api/uv.lock'])
  assert.deepEqual(report.guidance, ['AGENTS.md'])
  assert.deepEqual(report.ci, ['.github/workflows/check.yml'])
  assert.deepEqual(report.manifests.filter(m => m.ecosystem === 'Node'), [
    { file: 'package.json', ecosystem: 'Node', scripts: ['build', 'test:ci'] },
    { file: 'apps/web/package.json', ecosystem: 'Node', scripts: ['typecheck'] },
  ])
  assert.deepEqual(report.manifests.map(m => m.ecosystem).sort(), ['.NET', 'Go', 'Node', 'Node', 'Python', 'Rust'])
  assert.deepEqual(report.areas.ui, ['apps/web/pages/settings.tsx'])
  assert.deepEqual(report.areas.tests, ['apps/web/settings.test.ts'])
  assert.deepEqual(report.areas.policy, ['apps/api/roles.py'])
  assert.deepEqual(report.areas.data, ['apps/api/migrations/001.sql'])
  assert.ok(report.areas.api.includes('apps/api/roles.py'))
  assert.doesNotMatch(JSON.stringify(report), /should-never-print|private\.key|secrets|\.env/)
  assert.equal(existsSync(join(root, 'executed')), false)
  assert.deepEqual(readdirSync(root, { recursive: true }), before)
})

test('reports partial discovery for malformed manifests, samples and deep trees', t => {
  const root = fixture(t, {
    'package.json': 'invalid-with-private-detail',
    'app/package.json': ' '.repeat(512 * 1024 + 1),
    ['src/'.repeat(9) + 'go.mod']: '',
    ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => ['tests/' + i + '.js', ''])),
  })
  const report = map(root)
  assert.equal(report.incomplete, true)
  assert.equal(report.warnings.length, 4)
  assert.equal(report.manifests.length, 2)
  assert.equal(report.areas.tests.length, 8)
  assert.doesNotMatch(JSON.stringify(report), /private-detail/)
})

test('never traverses a linked directory, including a linked project root', t => {
  const root = fixture(t, {})
  const outside = fixture(t, { 'package.json': '{}' })
  const link = join(root, 'linked')
  symlinkSync(outside, link, 'junction')
  const report = map(root)
  assert.equal(report.skipped.links, 1)
  assert.equal(report.incomplete, true)
  assert.deepEqual(report.manifests, [])
  assert.equal(run(root, link).status, 2)
})

test('accepts an explicit root, rejects files and extra arguments', t => {
  const root = fixture(t, { 'app/go.mod': '' })
  assert.deepEqual(JSON.parse(run(root, 'app').stdout).manifests, [{ file: 'go.mod', ecosystem: 'Go' }])
  assert.equal(run(root, 'app/go.mod').status, 2)
  assert.equal(run(root, '.', '.').status, 2)
})
