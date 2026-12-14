import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { atlas } from '../skills/proofclimb/scripts/atlas.mjs'
import { lens } from '../skills/proofclimb/scripts/lens.mjs'

function fixture(t, files, options) {
  const dir = mkdtempSync(join(tmpdir(), 'proofclimb lenses '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, 'app'), store = join(dir, 'store')
  function put(file, content) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), content)
  }
  for (const [file, content] of Object.entries(files)) put(file, content)
  const build = options => atlas('build', root, store, undefined, options)
  const index = () => readFileSync(join(store, 'atlas.json'), 'utf8')
  const run = (...args) => lens(root, store, ...args)
  build(options)
  return { build, put, index, run }
}

test('lens shows shortest static paths with reference lines, deterministic ties and bounded cycles', t => {
  const { run, index } = fixture(t, {
    'owner.js': 'import "./b.js"',
    'a.js': '\nimport "./owner.js"',
    'b.js': 'import "./owner.js"\nimport "./a.js"',
    'tests/flow.js': 'import "../a.js"\nimport "../b.js"'
  })
  const before = index()
  const report = run('owner.js')
  assert.equal(report.exhaustive, false)
  assert.equal(report.next, null)
  assert.equal(report.total, 3)
  assert.deepEqual(report.paths.map(r => [r.file, r.depth, r.kind]),
    [['a.js', 1, 'reader'], ['b.js', 1, 'reader'], ['tests/flow.js', 2, 'test']])
  assert.deepEqual(report.paths[2].hops.map(h => [h.file, h.line, h.relation, h.to]),
    [['tests/flow.js', 1, 'imports', 'a.js'], ['a.js', 2, 'imports', 'owner.js']])
  assert.match(report.paths[2].hops[0].hash, /^[0-9a-f]{64}$/)
  const short = run('owner.js', '--depth', '1')
  assert.ok(short.incomplete && short.depthLimited)
  assert.equal(short.total, 2)
  assert.equal(run('tests\\flow.js').total, 0)
  assert.equal(index(), before)
})

test('lens preserves aliased call sites and symbol locations from AST parsers', t => {
  const { run } = fixture(t, {
    'rules.py': '\ndef allowed(person):\n    return person\n',
    'reader.py': 'from rules import allowed as ok\ndef apply(member):\n    return ok(member)\n'
  })
  const page = run('rules.py')
  if (!page.counts.parsers['python-ast']) return t.skip('Python unavailable')
  const hop = page.paths[0].hops[0]
  assert.deepEqual([hop.relation, hop.line, hop.scope, hop.name, hop.member, hop.definition, hop.sites],
    ['calls', 3, 'apply', 'ok', 'allowed', 2, 2])
})

test('lens reassembles Unicode pages exactly once across byte and count limits', t => {
  const files = { 'source.js': '' }
  for (let i = 0; i < 34; i++) files['عرض-' + i + '.js'] = 'import "./source.js"'
  const { run } = fixture(t, files)
  const first = run('source.js', '--bytes', '4096')
  assert.ok(first.incomplete && first.next && first.shown > 0 && first.shown < 34)
  const results = []
  let page = first
  for (;;) {
    assert.equal(results.length, page.offset)
    assert.ok(Buffer.byteLength(JSON.stringify(page, null, 2) + '\n') <= 4096)
    assert.ok(page.paths.length && page.paths.every(path => path.hops.length === path.depth))
    results.push(...page.paths)
    assert.ok(results.length <= 34)
    if (!page.next) break
    page = run('source.js', '--bytes', '4096', '--limit', '4', '--cursor', page.next)
    assert.ok(page.shown <= 4)
  }
  assert.equal(results.length, 34)
  assert.equal(new Set(results.map(r => r.file)).size, 34)
  assert.deepEqual(results, run('source.js').paths)
})

test('lens invalidates cursors after edits, query changes and reindexing with different budgets', t => {
  const { run, put, build } = fixture(t, {
    'source.js': '', 'one.js': 'import "./source.js"', 'two.js': 'import "./source.js"'
  })
  const first = () => run('source.js', '--limit', '1').next
  const cursor = first()
  assert.ok(cursor)
  assert.throws(() => run('one.js', '--cursor', cursor), /Cursor/)
  assert.throws(() => run('source.js', '--depth', '2', '--cursor', cursor), /Cursor/)
  assert.throws(() => run('source.js', '--cursor', cursor.replace(/^1/, '2')), /Cursor/)
  assert.equal(build({ maxRecords: 3000 }).parsed, 0)
  assert.throws(() => run('source.js', '--cursor', cursor), /Cursor/)
  const next = first()
  put('two.js', 'import "./source.js"\n')
  assert.throws(() => run('source.js'), /Stale/)
  build()
  assert.throws(() => run('source.js', '--cursor', next), /Cursor/)
  assert.equal(run('source.js').shown, 2)
})

test('lens exposes omissions, partial walks, empty searches and invalid options', t => {
  const { run } = fixture(t, { 'a.js': '', 'b.js': 'import "./a.js"', 'c.js': 'import "./a.js"' }, { maxFiles: 2 })
  const page = run('a.js')
  assert.ok(page.incomplete && page.graphGaps)
  assert.deepEqual(page.reached, ['maxFiles'])
  assert.ok(run('b.js').incomplete)
  assert.throws(() => run('c.js'), /not present/)
  for (const args of [['--depth', '0'], ['--limit', '10001'], ['--html', '--html-ar'],
    ['--cursor', 'bogus'], ['--bytes', '2'], ['--bytes', '5000', '--bytes', '6000'], ['--extra']])
    assert.throws(() => run('a.js', ...args))
})

test('lens cannot cut an individual path to fit the last available bytes', t => {
  const files = { '0.js': '' }
  for (let i = 1; i < 15; i++) files[i + '.js'] = 'import "./' + (i - 1) + '.js"'
  const { run } = fixture(t, files)
  const first = run('0.js', '--limit', '13', '--depth', '15')
  assert.equal(first.shown, 13)
  const args = ['0.js', '--depth', '15', '--cursor', first.next]
  assert.throws(() => run(...args, '--bytes', '4096'), /complete path/)
  const last = run(...args, '--bytes', '32768')
  assert.equal(last.next, null)
  assert.equal(last.paths[0].hops.length, 14)
})

test('lens exports offline interactive pages in both languages with escaped project data and valid CSP hashes', t => {
  const { run } = fixture(t, { 'base.js': '', 'x&y.js': 'import "./base.js"\nconst text = "unrelated content"' })
  for (const lang of ['ar', 'en']) {
    const html = run('base.js', lang === 'ar' ? '--html-ar' : '--html')
    assert.ok(html.includes('lang="' + lang + '"'))
    assert.doesNotMatch(html, /x&y|unrelated content|unsafe-inline|https?:\/\//)
    assert.match(html, /x\\u0026y/)
    for (const tag of ['script', 'style']) {
      const source = html.split('<' + tag + '>')[1].split('</' + tag + '>')[0]
      const hash = createHash('sha256').update(source).digest('base64')
      assert.ok(html.includes(tag + "-src 'sha256-" + hash + "'"))
    }
  }
})
