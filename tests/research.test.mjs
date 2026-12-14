import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { linkSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { research } from '../skills/proofclimb/scripts/research.mjs'

const cli = fileURLToPath(new URL('../skills/proofclimb/scripts/research.mjs', import.meta.url))
function fixture(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'proofclimb research '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const [file, body] of Object.entries(files)) {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, body)
  }
  return root
}
function run(...args) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 10000 })
}
function report(...args) {
  const result = run(...args)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stderr, '')
  return JSON.parse(result.stdout)
}

test('find interleaves definition, test, use and doc leads, hashing raw bytes without quoting source', t => {
  const code = '\uFEFF// never-print-this\r\nexport const decide = () => true\r\ndecide(); decide()\r\n'
  const root = fixture(t, {
    'notes.md': 'Explain decide',
    'api.ts': code,
    'tests/example.ts': 'assert(decide())',
    'entry.py': 'decide()\n# decide',
    'README.rst': 'ignored mismatch DECIDE',
  })
  const result = report('find', root, 'decide', '--limit', '4')
  assert.deepEqual(research('find', root, 'decide', 4), result)
  assert.deepEqual(result.matches, [
    { file: 'api.ts', line: 2, kind: 'definition' },
    { file: 'tests/example.ts', line: 1, kind: 'test' },
    { file: 'api.ts', line: 3, kind: 'use' },
    { file: 'notes.md', line: 1, kind: 'doc' },
  ])
  assert.equal(result.hashes['api.ts'], createHash('sha256').update(code).digest('hex'))
  assert.equal(result.hashes['entry.py'], undefined)
  assert.deepEqual(result.counts, { definition: 1, test: 1, use: 3, doc: 1 })
  assert.equal(result.incomplete, true)
  assert.doesNotMatch(JSON.stringify(result), /never-print-this|decide/)
  assert.equal(report('find', root, 'decide();').matches.length, 1)
  assert.deepEqual(report('find', root, '.*').matches, [])
  assert.equal(report('find', root, 'decide').incomplete, false)
})

test('search ignores a nested junction and still reports the neighboring regular file', t => {
  const root = fixture(t, { 'src/control.js': 'lookup()' })
  const other = fixture(t, { 'report.js': 'lookup()' })
  symlinkSync(other, join(root, 'src', 'elsewhere'), 'junction')
  const result = report('find', root, 'lookup')
  assert.deepEqual(result.matches.map(r => r.file), ['src/control.js'])
  assert.equal(result.skipped.links, 1)
})

test('JS and TS links stay local, follow barrels and cycles, and avoid executing code', t => {
  const root = fixture(t, {
    'src/rule.ts': "import './db'; export const check = true",
    'src/index.ts': "export {\n  check\n} from './rule.js'",
    'src/db.js': "import './index'",
    'tests/a.spec.cjs': "require('../src')",
    'ui.tsx': "const load = import('./src/rule')",
    'unrelated.js': "/* import './src/rule' */\n// require('./src/rule')\nconst str = \"import './src/rule'\"",
    'dynamic.js': "const other = require('./src/rule' + suffix)",
    'other/rule.ts': 'throw new Error("should-never-print")',
    'other/index.ts': "import './rule'",
    'runner.cjs': "require('fs').writeFileSync(require('path').join(__dirname, 'executed'), 'never')",
  })
  const before = readdirSync(root, { recursive: true })
  const result = report('impact', root, './src/rule.ts')
  assert.deepEqual(research('impact', root, 'src/rule.ts'), result)
  assert.equal(result.incomplete, false)
  assert.equal(result.target, 'src/rule.ts')
  assert.deepEqual(result.dependents, [
    { file: 'ui.tsx', line: 1, via: 'src/rule.ts', depth: 1, kind: 'use' },
    { file: 'src/index.ts', line: 3, via: 'src/rule.ts', depth: 1, kind: 'use' },
    { file: 'src/db.js', line: 1, via: 'src/index.ts', depth: 2, kind: 'use' },
    { file: 'tests/a.spec.cjs', line: 1, via: 'src/index.ts', depth: 2, kind: 'test' },
  ])
  assert.equal(Object.keys(result.hashes).length, 5)
  assert.deepEqual(readdirSync(root, { recursive: true }), before)
  const partial = report('impact', root, 'src\\rule.ts', '--depth', '1')
  assert.equal(partial.incomplete, true)
  assert.deepEqual(partial.dependents, result.dependents.slice(0, 2))
})

test('Python traces relative, aliased, multiline and src-layout imports', t => {
  const root = fixture(t, {
    'src/app/rule.py': 'def allowed(): pass',
    'src/app/logic/__init__.py': 'from ..rule import allowed as ok',
    'src/app/http.py': 'from . import (\n  logic,\n)',
    'tests/test_http.py': '# integration\nimport sys, app.http as handler',
    'unrelated.py': '# from app import rule\n"""\nimport app.rule\n"""',
  })
  const result = report('impact', root, 'src/app/rule.py')
  assert.equal(result.incomplete, false)
  assert.deepEqual(result.dependents, [
    { file: 'src/app/logic/__init__.py', line: 1, via: 'src/app/rule.py', depth: 1, kind: 'use' },
    { file: 'src/app/http.py', line: 1, via: 'src/app/logic/__init__.py', depth: 2, kind: 'use' },
    { file: 'tests/test_http.py', line: 2, via: 'src/app/http.py', depth: 3, kind: 'test' },
  ])
})

test('PHP traces declared names across namespaces without guessing from basenames', t => {
  const root = fixture(t, {
    'lib/core.php': '<?php namespace Domain; final class Gate {}',
    'lib/svc.php': '<?php namespace Web;\nuse Domain\\Gate as Rule; class Service {}',
    'lib/Other.php': '<?php namespace Other; class Gate {}',
    'lib/consumer.php': '<?php namespace Other; new Gate(); // use Domain\\Gate;',
    'ServiceTest.php': '<?php\n\\Web\\Service::probe();',
  })
  const result = report('impact', root, 'lib/core.php')
  assert.equal(result.incomplete, false)
  assert.deepEqual(result.dependents, [
    { file: 'lib/svc.php', line: 2, via: 'lib/core.php', depth: 1, kind: 'use' },
    { file: 'ServiceTest.php', line: 2, via: 'lib/svc.php', depth: 2, kind: 'test' },
  ])
})

test('skips private, generated, dependency, hidden, binary and oversized files without leaking paths', t => {
  const hidden = ['.env', 'prod.env.json', '.hidden/file.ts', 'PRIVATE/s.py', 'credentials.json',
    'keys/pass.py', 'API_KEY.txt', 'clientSecret.json', 'privateKey.ts', 'service-account.json',
    'password.yml', 'node_modules/m/a.ts', 'vendor/p.php', 'dist/main.js',
    'gen/foo.ts', 'app.min.js', 'bundle.js', 'package-lock.json', 'unknown.dat']
  const root = fixture(t, {
    ...Object.fromEntries(hidden.map(file => [file, 'sample'])),
    'huge.py': 'sample' + ' '.repeat(512 * 1024),
    'wide.js': 'sample' + 'x'.repeat(4097),
    'auto.js': '// @generated\nsample',
    'invalid.txt': Buffer.from([0xff, 0xfe]),
    'binary.js': 'sample\0',
    'source.js': 'sample',
  })
  const result = report('find', root, 'sample')
  assert.deepEqual(result.matches, [{ file: 'source.js', line: 1, kind: 'use' }])
  assert.equal(result.scanned.files, 1)
  assert.equal(result.skipped.oversized, 1)
  assert.equal(result.skipped.binary, 2)
  assert.equal(result.incomplete, true)
  for (const file of hidden) assert.equal(JSON.stringify(result).includes(file), false)
  assert.equal(run('impact', root, 'credentials.json').status, 2)
})

test('limits traversal and rejects linked roots, junctions, hard links and escaping targets', t => {
  const outside = fixture(t, { 'outside.py': 'marker' })
  const root = fixture(t, { ['src/'.repeat(13) + 'deep.js']: 'marker' })
  const link = join(root, 'linked')
  symlinkSync(outside, link, 'junction')
  linkSync(join(outside, 'outside.py'), join(root, 'hard.py'))
  const result = report('find', root, 'marker')
  assert.deepEqual(result.matches, [])
  assert.equal(result.skipped.links, 2)
  assert.equal(result.incomplete, true)
  assert.ok(result.warnings.some(text => text.includes('nesting')))
  assert.equal(run('find', link, 'marker').status, 2)
  assert.equal(run('impact', root, '../outside.py').status, 2)
  assert.equal(run('impact', root, join(outside, 'outside.py')).status, 2)
})

test('reports unsupported resolution and rejects malformed CLI options', t => {
  const root = fixture(t, { 'app.go': 'package app', 'lib.ts': "import './missing'" })
  assert.throws(() => research('impact', root, 'lib.ts', '2'), /Invalid/)
  assert.throws(() => research('find', root, 'example', -2), /Invalid/)
  assert.equal(report('impact', root, 'app.go').incomplete, true)
  assert.equal(report('impact', root, 'lib.ts').incomplete, true)
  for (const args of [
    ['find', root, ''], ['find', root, 'x', '--limit', '0'], ['find', root, 'x', '--depth', '2'],
    ['impact', root, 'app.go', '--depth', '9'], ['impact', root, 'app.go', '--depth'], ['missing', root, 'x'],
  ]) {
    const result = run(...args)
    assert.equal(result.status, 2)
    assert.equal(result.stdout, '')
    assert.equal(result.stderr.includes(root), false)
  }
})
