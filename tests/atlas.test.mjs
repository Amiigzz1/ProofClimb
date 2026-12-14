import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { atlas } from '../skills/proofclimb/scripts/atlas.mjs'

const cli = fileURLToPath(new URL('../skills/proofclimb/scripts/hc.mjs', import.meta.url))
const hasPython = spawnSync(process.platform === 'win32' ? 'python' : 'python3',
  ['-I', '-S', '-c', 'import ast, sys; sys.exit(sys.version_info < (3, 8))'], { timeout: 10000 }).status === 0
function fixture(t, contents = {}) {
  const base = mkdtempSync(join(tmpdir(), 'atlas sample '))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = join(base, 'checkout'), store = join(base, 'record')
  mkdirSync(root)
  const put = (file, source) => {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), source)
  }
  for (const [file, source] of Object.entries(contents)) put(file, source)
  const build = options => atlas('build', root, store, undefined, options)
  const query = (mode, value, options) => atlas(mode, root, store, value, options)
  const run = (code, mode, ...args) => {
    const r = spawnSync(process.execPath, [cli, 'atlas', mode, root, store, ...args], { encoding: 'utf8' })
    assert.equal(r.status, code, r.stdout + r.stderr)
    return JSON.parse(r.stdout)
  }
  const read = () => readFileSync(join(store, 'atlas.json'), 'utf8')
  return { root, store, base, put, build, query, read, run }
}

test('Python AST traces scoped imports, aliases, inheritance, calls and local methods without loading project code', t => {
  if (!hasPython) return t.skip('Python 3.8+ is required to verify Python AST extraction')
  const { build, query, root, read } = fixture(t, {
    'src/catalog/rules.py': 'class Base: pass\n\ndef allowed(value):\n    return value\n',
    'src/catalog/view.py': [
      'from .rules import Base as Parent', 'class Child(Parent):',
      '    def run(self, value):', '        from .rules import allowed as can',
      '        return can(value)', '    def repeat(self, x):', '        return self.run(x)',
      'open("NEVER_RUN", "w")', '# pretend()', 'text = "class Ignore: pass"'
    ].join('\n'),
    'tests/test_view.py': 'import catalog.view as current\ncurrent.Child()',
    'bad.py': 'def unfinished('
  })
  const report = build()
  assert.equal(report.counts.parsers['python-ast'], 3)
  assert.equal(report.counts.fallbacks, 1)
  assert.equal(query('show', 'bad.py').parser, 'lexical')
  assert.equal(report.incomplete, true)
  const view = query('show', 'src/catalog/view.py')
  assert.ok(view.symbols.some(s => s.name === 'Child.run' && s.line === 3))
  assert.ok(view.refs.some(r => r.kind === 'imports' && r.line === 4 && r.scope === 'Child.run'))
  assert.ok(view.refs.some(r => r.kind === 'extends' && r.to === 'src/catalog/rules.py' && r.definition === 1))
  assert.ok(view.refs.some(r => r.kind === 'calls' && r.name === 'can' && r.definition === 3 && r.line === 5))
  assert.ok(view.refs.some(r => r.name === 'self.run' && r.to === view.file && r.definition === 3))
  assert.deepEqual(query('impact', 'src/catalog/rules.py').dependents.map(d => d.file),
    ['src/catalog/view.py', 'tests/test_view.py'])
  assert.doesNotMatch(read(), /NEVER_RUN|pretend|Ignore/)
  assert.ok(!existsSync(join(root, 'NEVER_RUN')))
})

test('TypeScript support never auto-loads compiler code from the target', t => {
  const { build, root, query, read } = fixture(t, {
    'node_modules/typescript/lib/typescript.js': 'throw Error("PACKAGE_RAN")',
    'ui.tsx': 'import { base } from "./lib.js"\nexport const view = () => base()',
    'lib.ts': 'export function base() { return "PRIVATE_TEXT" }',
    'ignore.js': '/* function fake() {} */'
  })
  assert.throws(() => build({ typescript: join(root, 'node_modules/typescript/lib/typescript.js') }), /outside/)
  build()
  const report = query('show', 'ui.tsx')
  assert.ok(['lexical', 'typescript-ast'].includes(report.parser))
  assert.ok(report.refs.some(r => r.to === 'lib.ts' && r.kind === 'imports'))
  assert.doesNotMatch(read(), /PACKAGE_RAN|PRIVATE_TEXT|fake/)
})

if (process.env.PROOFCLIMB_TYPESCRIPT) {
  test('trusted compiler maps generic classes, typed aliases, imported calls and syntax fallback', t => {
    const { build, query, read } = fixture(t, {
      'lib.ts': 'export class Base<T> {}\nexport const render = (value: number) => value',
      'ui.tsx': [
        'import { Base, render as draw } from "./lib.js"',
        'class UI extends Base<number> {',
        '  run() { return draw(42) }',
        '}',
        'const hint = "draw(SECRET_VALUE)"'
      ].join('\n'),
      'broken.js': 'function malformed('
    })
    assert.equal(build().counts.parsers['typescript-ast'], 2)
    const ui = query('show', 'ui.tsx')
    assert.ok(ui.symbols.some(s => s.name === 'UI.run'))
    assert.ok(ui.refs.some(r => r.name === 'draw' && r.scope === 'UI.run' && r.line === 3 && r.definition === 2))
    assert.ok(ui.refs.some(r => r.kind === 'extends' && r.to === 'lib.ts' && r.definition === 1))
    assert.equal(query('show', 'broken.js').parser, 'lexical')
    assert.doesNotMatch(read(), /SECRET_VALUE/)
  })
}

test('fresh processes detect same-size edits, additions and deletions, then relink cached consumers', t => {
  const { run, root, put, read } = fixture(t, {
    'target.js': 'export function left() {}',
    'entry.mjs': 'import "./target.js"; import "./later.js"',
    'tests/test.mjs': 'import "../entry.mjs"'
  })
  const first = run(0, 'build')
  assert.equal(first.parsed, 3)
  assert.equal(run(0, 'build').reused, 3)
  const before = read()
  const target = join(root, 'target.js')
  const { atime, mtime } = statSync(target)
  put('target.js', 'export function next() {}')
  utimesSync(target, atime, mtime)
  const stale = run(2, 'find', 'left')
  assert.equal(stale.stale, true)
  assert.equal(stale.changes.changed, 1)
  assert.equal(stale.matches, undefined)
  assert.equal(read(), before)
  assert.equal(run(0, 'build').parsed, 1)
  assert.equal(run(0, 'find', 'left').total, 0)
  assert.equal(run(0, 'find', 'NEXT').matches[0].kind, 'function')
  unlinkSync(target)
  put('later.js', 'export const added = () => true')
  assert.equal(run(2, 'status').stale, true)
  const diff = run(0, 'build')
  assert.equal(diff.changes.added, 1)
  assert.equal(diff.changes.removed, 1)
  assert.equal(diff.reused, 2)
  const entry = run(0, 'show', 'entry.mjs')
  assert.deepEqual(entry.refs.map(ref => ref.to), [undefined, 'later.js'])
  assert.deepEqual(run(0, 'impact', 'later.js').dependents.map(d => d.file), ['entry.mjs', 'tests/test.mjs'])
  assert.equal(run(0, 'impact', 'later.js', '--depth', '1').truncated, true)
  assert.equal(run(0, 'find', '.js', '--limit', '1').truncated, true)
  assert.notEqual(diff.revision, first.revision)
})

test('duplicate PHP class names stay ambiguous until resolved, including cached references', t => {
  const { build, query, root } = fixture(t, {
    'catalog.php': '<?php namespace Store;\nclass Product {}',
    'copy.php': '<?php namespace Store; class Product {}',
    'reader.php': '<?php namespace Web; use Store\\Product as Item; class Page {}',
    'notes.md': 'Store\\Product'
  })
  assert.ok(build().counts.ambiguous >= 1)
  assert.deepEqual(query('impact', 'catalog.php').dependents, [])
  unlinkSync(join(root, 'copy.php'))
  assert.equal(build().parsed, 0)
  assert.equal(query('impact', 'catalog.php').dependents[0].file, 'reader.php')
  assert.equal(query('show', 'reader.php').refs.find(r => r.to === 'catalog.php').definition, 2)
  assert.equal(query('show', 'notes.md').parser, 'path-only')
})

test('reject linked paths, tampered cache, unrelated checkouts and writes inside the checkout', t => {
  const { build, query, root, base, store, read } = fixture(t, {
    'keep.js': 'export function accept() {}',
    'private.ts': 'function hidden() {}',
    '.config/skip.js': 'function hidden() {}',
    'app.min.js': 'function hidden() {}',
    'auto.ts': '// auto-generated\nfunction hidden() {}',
    'binary.js': '\x00bad',
    'app.env.js': 'function hidden() {}'
  })
  const other = join(base, 'other')
  mkdirSync(other)
  writeFileSync(join(other, 'outside.js'), 'function hidden() {}')
  symlinkSync(other, join(root, 'link'), 'junction')
  linkSync(join(other, 'outside.js'), join(root, 'also.js'))
  symlinkSync(root, join(base, 'alias'), 'junction')
  assert.throws(() => atlas('build', root, join(base, 'alias', 'store')), /outside/)
  assert.throws(() => atlas('build', join(base, 'alias'), store), /regular/)
  const result = build()
  assert.equal(result.scanned.files, 1)
  assert.equal(result.skipped.links, 2)
  assert.equal(result.skipped.binary, 1)
  assert.equal(result.skipped.generated, 1)
  assert.doesNotMatch(read(), /hidden|outside\.js|private\.ts|env\.js/)
  assert.throws(() => atlas('status', other, store), /checkout/)
  assert.throws(() => query('show', '../other/outside.js'), /not present/)
  const file = join(store, 'atlas.json')
  const previous = read()
  writeFileSync(join(store, 'atlas.lock'), 'active')
  assert.throws(build, /EEXIST/)
  assert.equal(read(), previous)
  unlinkSync(join(store, 'atlas.lock'))
  writeFileSync(file, previous.replace('accept', 'broken'))
  assert.throws(build, /checkpoint/)
  assert.equal(readdirSync(store).length, 1)
  unlinkSync(file)
  linkSync(join(root, 'keep.js'), file)
  assert.throws(build, /private/)
})

test('scope limits are explicit, repeatable and can be raised without stale truncated records', t => {
  const { build, query, run } = fixture(t, {
    'a.js': 'function one() {}\nfunction two() {}',
    'b.js': 'import "./a"',
    'nested/deeper/test.js': 'import "../../a"'
  })
  const bounded = build({ maxFiles: 1, maxRecords: 1 })
  assert.equal(bounded.scanned.files, 1)
  assert.equal(bounded.counts.truncatedFiles, 1)
  assert.ok(bounded.warnings.some(w => w.includes('maxFiles')))
  assert.equal(query('status').stale, false)
  const expanded = build({ maxFiles: 10, maxRecords: 20 })
  assert.equal(expanded.scanned.files, 3)
  assert.equal(expanded.counts.truncatedFiles, 0)
  assert.equal(query('find', 'two').total, 1)
  assert.ok(build({ maxDepth: 1 }).warnings.some(w => w.includes('maxDepth')))
  assert.ok(build({ maxBytes: 8 }).warnings.some(w => w.includes('maxBytes')))
  assert.ok(build({ maxFileBytes: 6 }).skipped.oversized)
  assert.equal(run(2, 'build', '--max-files', '0').decision, 'pending')
  assert.equal(run(2, 'find', 'one', '--limit', 'many').decision, 'pending')
})

test('atlas reaches beyond the former 4,000-file, 512 KiB and 12-directory ceilings', t => {
  const { build, put, query } = fixture(t)
  for (let n = 0; n < 4001; n++) put('parts/f' + n + '.txt', 'sample')
  const deep = 'sub/'.repeat(14) + 'last.js'
  put(deep, '// ' + 'A'.repeat(530000) + '\nexport function reached() {}')
  const result = build()
  assert.equal(result.scanned.files, 4002)
  assert.equal(result.skipped.oversized, 0)
  assert.deepEqual(result.reached, [])
  assert.equal(query('find', 'reached').matches[0].file, deep)
  assert.equal(build().reused, 4002)
})
