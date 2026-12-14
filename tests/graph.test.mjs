import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { graph } from '../skills/proofclimb/scripts/graph.mjs'
import { runtime, recorder } from '../skills/proofclimb/scripts/runtime.mjs'

const scripts = fileURLToPath(new URL('../skills/proofclimb/scripts/', import.meta.url))
test('the runtime example exercises a delayed effect after an initially covered trace', () => {
  const demo = fileURLToPath(new URL('../examples/runtime/demo.mjs', import.meta.url))
  const result = spawnSync(process.execPath, [demo], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Pending.*reminder\.send/)
})

function fixture(t, files) {
  const base = mkdtempSync(join(tmpdir(), 'hc graph '))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = join(base, 'project')
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), contents)
  }
  return { root, base }
}
const command = (file, ...args) => spawnSync(process.execPath, [join(scripts, file + '.mjs'), ...args], { encoding: 'utf8' })
const call = (g, from, kind, to) => g.edges.some(e => e.from === 'file:' + from && e.kind === kind && e.to === to)

test('graph includes workspace, importers and dependencies, table readers and projected rules without running modules', t => {
  const { root } = fixture(t, {
    'package.json': '{"scripts":{"test":"PRIVATE_VALUE"}}',
    'db/schema.sql': 'CREATE TABLE loans (desk_id INTEGER, active INTEGER);',
    'src/route.ts': 'import { move } from "./move.js"',
    'src/page.ts': 'import "./route"',
    'src/util.ts': 'export const check = x => x\nexport function notify() {}\n// queue.enqueue(record)',
    'src/move.ts': [
      'import { check } from "./util"',
      'throw new Error("DO_NOT_RUN")',
      'export function move(actor, record, desk) {',
      ' if (actor.role !== "HIDDEN_ROLE") return false',
      ' if (!check(record.active)) return false',
      ' record.desk_id = desk',
      ' queue.enqueue(record)',
      '}'
    ].join('\n'),
    'stats.sql': 'SELECT count(*) FROM loans WHERE loans.desk_id = :desk',
    'machine.py': 'return db.execute("SELECT * FROM loans WHERE desk_id = ?", (n,))',
    'tests/test_loan.py': 'assert loan.desk_id',
    '.env': 'DO_NOT_READ',
    'private.txt': 'DO_NOT_READ',
    'secret-store.ts': 'let desk_id = "DO_NOT_READ"',
    'other.ts': 'const ignored = "HIDDEN_ROLE"'
  })
  const before = readdirSync(root, { recursive: true })
  const g = graph(root, 'src/move.ts')
  const r = command('graph', root, 'src/move.ts')
  assert.equal(r.status, 0)
  assert.deepEqual(JSON.parse(r.stdout), g)
  assert.deepEqual(before, readdirSync(root, { recursive: true }))
  assert.doesNotMatch(JSON.stringify(g), /PRIVATE_VALUE|DO_NOT_|HIDDEN_ROLE|secret-store|throw new|other\.ts/)
  assert.ok(g.nodes.some(n => n.kind === 'workspace' && n.label === 'package.json'))
  assert.ok(g.nodes.some(n => n.kind === 'symbol' && n.label === 'move'))
  assert.ok(call(g, 'src/page.ts', 'imports', 'file:src/route.ts'))
  assert.ok(call(g, 'src/route.ts', 'imports', 'file:src/move.ts'))
  assert.ok(call(g, 'src/move.ts', 'imports', 'file:src/util.ts'))
  assert.ok(call(g, 'src/move.ts', 'write', 'field:record.desk_id'))
  assert.ok(call(g, 'stats.sql', 'query', 'table:loans'))
  assert.ok(call(g, 'machine.py', 'query', 'table:loans'))
  assert.ok(call(g, 'src/move.ts', 'queue', 'effect:queue.enqueue'))
  assert.equal(g.edges.some(e => e.from === 'file:src/util.ts' && e.to.startsWith('effect:')), false)
  assert.ok(g.rules.some(r => r.kind === 'policy' && r.location === 'src/move.ts:4' && r.fields.includes('actor.role')))
  assert.ok(g.rules.some(r => r.kind === 'aggregation' && r.location === 'stats.sql:1'))
  assert.ok(g.rules.every(r => r.status === 'candidate'))
  const ids = new Set(g.nodes.map(n => n.id))
  assert.equal(ids.size, g.nodes.length)
  assert.ok(g.edges.every(e => ids.has(e.from) && ids.has(e.to)))
  writeFileSync(join(root, 'src/util.ts'), 'export const check = x => !x')
  assert.notEqual(graph(root, g.focus, g.requestedFields).revision, g.revision)
})

test('upstream walks are bounded, explicit fields work, missing and private input is rejected', t => {
  const { root } = fixture(t, {
    'a.js': 'import "./b"; record.shelf = 1',
    'b.js': 'import "./c"',
    'c.js': 'import "./d"',
    'd.js': 'export const count = 10'
  })
  const g = graph(root, 'a.js', ['shelf'])
  assert.deepEqual(g.requestedFields, ['shelf'])
  assert.ok(call(g, 'a.js', 'write', 'field:record.shelf'))
  assert.ok(Object.hasOwn(g.hashes, 'c.js'))
  assert.ok(!Object.hasOwn(g.hashes, 'd.js'))
  assert.ok(g.warnings.some(s => /depth/.test(s)))
  assert.equal(command('graph', root, '../file.js').status, 2)
  assert.throws(() => graph(root, 'a.js', ['password']))
})

test('opt-in recorder preserves function results and captures only effect metadata, including async in flight and failure', async t => {
  const { root, base } = fixture(t, {
    'worker.js': 'item.desk_id = destination\ncache.set()\nqueue.enqueue()\nmailer.send()\nevents.emit()'
  })
  const g = graph(root, 'worker.js')
  const r = recorder(g.revision)
  const item = { desk_id: 'PRIVATE_VALUE' }
  const update = r.wrap('worker.js', 'write', 'item.desk_id', function (desk) {
    this.desk_id = desk
    return this
  }, () => item)
  assert.equal(update.call(item, 'PRIVATE_NEW'), item)
  assert.equal(update.call(item, 'PRIVATE_NEW'), item)
  const queue = r.wrap('worker.js', 'queue', 'queue.enqueue', async () => 'PRIVATE_RESULT')
  const job = queue()
  assert.equal(runtime(g, r.packet()).decision, 'pending')
  assert.equal(await job, 'PRIVATE_RESULT')
  r.observe('worker.js', 'cache', 'cache.set')
  r.observe('worker.js', 'notify', 'mailer.send')
  r.observe('worker.js', 'event', 'events.emit')
  const packet = r.packet()
  const result = runtime(g, packet)
  assert.equal(result.decision, 'covered')
  assert.deepEqual(result.observed.slice(0,2).map(e => e.changed), [true,false])
  assert.equal(result.matched, 5)
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_/)
  const file = join(base, 'g.json'), events = join(base, 'events.json')
  writeFileSync(file, JSON.stringify(g))
  writeFileSync(events, JSON.stringify(packet))
  const executed = command('runtime', file, events)
  assert.equal(executed.status, 0)
  assert.deepEqual(JSON.parse(executed.stdout), result)
  const failure = new Error('PRIVATE_ERROR')
  const bad = r.wrap('worker.js', 'notify', 'mailer.send', () => { throw failure })
  assert.throws(bad, e => e === failure)
  assert.equal(runtime(g, r.packet()).decision, 'pending')
  assert.doesNotMatch(JSON.stringify(r.packet()), /PRIVATE_ERROR/)
  assert.equal(readFileSync(events, 'utf8'), JSON.stringify(packet))
})

test('unexpected effects, stale revisions, invalid inputs and empty traces do not look verified', t => {
  const { root, base } = fixture(t, { 'write.js': 'item.member_id = member' })
  const g = graph(root, 'write.js')
  const r = recorder(g.revision)
  assert.equal(runtime(g, r.packet()).decision, 'pending')
  r.observe('write.js', 'queue', 'recalculate')
  const result = runtime(g, r.packet())
  assert.equal(result.decision, 'pending')
  assert.equal(result.unexpected[0].target, 'recalculate')
  assert.throws(() => r.observe('write.js', 'notify', 'person@example.com'))
  assert.throws(() => r.observe('write.js', 'read', 'apiKey'))
  assert.throws(() => r.observe('../file.js', 'write', 'name'))
  assert.throws(() => runtime(g, { ...r.packet(), revision: 'old' }))
  const data = r.packet()
  data.events[0].message = 'DO_NOT_EXPORT'
  assert.throws(() => runtime(g, data))
  const file = join(base, 'graph.json'), events = join(base, 'events.json')
  writeFileSync(file, JSON.stringify(g))
  writeFileSync(events, 'DO_NOT_EXPORT')
  const bad = command('runtime', file, events)
  assert.equal(bad.status, 2)
  assert.doesNotMatch(bad.stdout + bad.stderr, /DO_NOT_EXPORT/)
})

test('SQLite callback captures attempts on a disposable database and does not include row contents', t => {
  const python = ['python3', 'python'].find(p => spawnSync(p, ['-B', '-c', 'import sqlite3']).status === 0)
  if (!python) return t.skip('Python with SQLite unavailable')
  const sql = "UPDATE books SET title=? WHERE book_id=?\nSELECT title FROM books WHERE book_id=?"
  const { root } = fixture(t, { 'books.sql': sql })
  const g = graph(root, 'books.sql')
  const code = [
    'import sqlite3, sys, json',
    'sys.path.insert(0, sys.argv[1])',
    'from runtime_sqlite import capture_sqlite',
    "db=sqlite3.connect(':memory:')",
    "db.execute('CREATE TABLE books(book_id INTEGER, title TEXT)')",
    "db.execute('INSERT INTO books VALUES(1, NULL)')",
    "with capture_sqlite(db, sys.argv[2], 'books.sql') as packet:",
    '    update, query = sys.argv[3].splitlines()',
    '    db.execute(update, ("PRIVATE from mistake",1))',
    '    assert db.execute(query,(1,)).fetchone()==("PRIVATE from mistake",)',
    "db.execute('DELETE FROM books')",
    'print(json.dumps(packet))'
  ].join('\n')
  const capture = spawnSync(python, ['-B', '-c', code, scripts, g.revision, sql], { encoding: 'utf8' })
  assert.equal(capture.status, 0, capture.stderr)
  assert.doesNotMatch(capture.stdout, /PRIVATE|mistake|SELECT/)
  const compared = runtime(g, JSON.parse(capture.stdout))
  assert.equal(compared.decision, 'covered')
  assert.deepEqual(compared.observed.map(r => r.kind), ['write', 'query'])
  assert.ok(compared.observed.every(r => r.status === 'attempt'))
})
