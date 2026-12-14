import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { links } from '../skills/proofclimb/scripts/links.mjs'

const cli = fileURLToPath(new URL('../skills/proofclimb/scripts/links.mjs', import.meta.url))
function fixture(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'proofclimb links '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const [name, body] of Object.entries(files)) {
    const file = join(root, name)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, body)
  }
  return root
}

test('shared data fields uncover independent consumers and separate current and stored relationships', t => {
  const ddl = 'CREATE TABLE tickets (\n lead_id BIGINT,\n filed_by INT,\n status TEXT\n);'
  const root = fixture(t, {
    'db/schema.sql': ddl,
    'db/members.sql': 'CREATE TABLE people (lead_id INTEGER);',
    'report.sql': 'SELECT tickets.lead_id, COUNT(*) FROM tickets GROUP BY tickets.lead_id',
    'route.php': '<?php $ticket->lead_id = $person->lead_id;',
    'summary.ts': 'const current = people.leadId === me',
    'owner.py': 'actor = ticket["filed_by"]',
    'test_flow.py': 'assert payload["status"]',
    'notes.md': 'The lead_id is a persisted value.',
    'unrelated.ts': 'const old_lead_id = 500',
  })
  const result = links(root, 'db\\schema.sql')
  const invoke = spawnSync(process.execPath, [cli, root, './db/schema.sql'], { encoding: 'utf8' })
  assert.equal(invoke.status, 0, invoke.stderr)
  assert.deepEqual(JSON.parse(invoke.stdout), result)
  assert.equal(result.focus, 'db/schema.sql')
  assert.deepEqual(result.consumers.sort(), ['db/members.sql', 'owner.py', 'report.sql', 'route.php', 'summary.ts'])
  assert.deepEqual(result.tests, ['test_flow.py'])
  assert.deepEqual(result.fields.find(f => f.name === 'lead_id').qualifiers, ['people', 'person', 'ticket', 'tickets'])
  assert.match(result.warnings.join(' '), /multiple qualifiers/)
  assert.deepEqual(result.matches.filter(m => m.file === 'route.php').map(m => [m.kind, m.qualifier]),
    [['write', 'ticket'], ['read', 'person']])
  assert.ok(result.matches.some(m => m.file === 'db/schema.sql' && m.line === 2 && m.kind === 'schema' && m.qualifier === 'tickets'))
  assert.ok(result.matches.some(m => m.file === 'notes.md' && m.kind === 'doc'))
  assert.equal(result.hashes['db/schema.sql'], createHash('sha256').update(ddl).digest('hex'))
})

test('explicit fields augment inferred flags and link ORM names, SQL writes and query filters', t => {
  const root = fixture(t, {
    'assignment.ts': 'row.closedBy = me\nif (row.isArchived) return row.ownerID',
    'query.php': "$q->where('is_archived', true);",
    'assign.sql': 'UPDATE tasks SET closed_by = 2 WHERE owner_id = 3',
    'file.py': 'return config["defer"]',
  })
  const result = links(root, 'assignment.ts', ['defer'])
  assert.deepEqual(result.fields.map(f => f.name), ['defer', 'closedBy', 'isArchived', 'ownerID'])
  assert.equal(result.fields[0].explicit, true)
  assert.deepEqual(result.matches.filter(m => m.file === 'assign.sql').map(m => [m.field, m.kind]),
    [['closedBy', 'write'], ['ownerID', 'read']])
  assert.deepEqual(result.consumers, ['assign.sql', 'file.py', 'query.php'])
  assert.equal(result.incomplete, false)
})

test('does not execute project files or emit scalar values and skips filtered inputs', t => {
  const root = fixture(t, {
    'focus.js': 'const config = { "current_id": "scalar_id", "note": "example.current_id", apiKeyId: 0 }\n// internal_id',
    'other.js': "require('fs').writeFileSync('side-effect', 'danger'); const ref = item.currentId",
    'secrets.ini': 'thing.current_id',
    '.env': 'thing.current_id',
    'vendor/test.js': 'thing.current_id',
    'sensitive.js': 'const note = "value.current_id"; const label = "confidential_id"',
  })
  const before = readdirSync(root, { recursive: true })
  const result = spawnSync(process.execPath, [cli, root, 'focus.js'], { encoding: 'utf8', cwd: root })
  assert.equal(result.status, 0)
  assert.deepEqual(JSON.parse(result.stdout).consumers, ['other.js'])
  assert.doesNotMatch(result.stdout, /scalar|example|value|apiKey|internal|secret|vendor|side-effect|confidential/)
  assert.deepEqual(readdirSync(root, { recursive: true }), before)
})

test('query selectors can connect model columns to a report with no module dependency', t => {
  const root = fixture(t, {
    'model.php': "protected $fillable = ['category_id', 'published_by'];",
    'aggregate.php': "$query->selectRaw('products.category_id, count(*) as total');",
    'worker.php': "$job->published_by = $actor;",
  })
  const result = links(root, 'model.php')
  assert.deepEqual(result.consumers, ['aggregate.php', 'worker.php'])
  assert.deepEqual(result.fields[0].qualifiers, ['products'])
  assert.deepEqual(result.fields[1].qualifiers, ['job'])
})

test('single-line SQL in Python, JavaScript and PHP finds disconnected queries, updates and inserts', t => {
  const root = fixture(t, {
    'schema.sql': 'CREATE TABLE loans (reader_id INT, desk_id INT, active BOOLEAN);',
    'counter.py': 'return db.execute("SELECT l.id FROM loans l JOIN readers r ON l.reader_id=r.id WHERE r.desk_id=? AND l.active=1 ORDER BY l.id", (desk,)).fetchall()',
    'batch.js': 'await db.query(\x60UPDATE loans SET desk_id = ? WHERE reader_id = ?\x60, args)',
    'create.php': "$db->prepare('INSERT INTO loans(reader_id, desk_id) VALUES (?, ?)');",
    'unused.ts': 'const label = "Select a reader_id"',
  })
  const result = links(root, 'schema.sql')
  assert.deepEqual(result.consumers, ['batch.js', 'counter.py', 'create.php'])
  const found = file => result.matches.filter(row => row.file === file).map(row => [row.field, row.kind, row.qualifier])
  assert.deepEqual(found('counter.py'), [['reader_id', 'read', 'l'], ['desk_id', 'read', 'r'], ['active', 'read', 'l']])
  assert.deepEqual(found('batch.js'), [['desk_id', 'write', undefined], ['reader_id', 'read', undefined]])
  assert.deepEqual(found('create.php'), [['reader_id', 'write', undefined], ['desk_id', 'write', undefined]])
  assert.deepEqual(links(root, 'counter.py').fields.map(f => f.name), ['reader_id', 'desk_id', 'active'])
})

test('embedded SQL omits quoted values, labels, placeholders, sensitive names, and comments', t => {
  const root = fixture(t, {
    'focus.py': 'sql = "SELECT l.reader_id AS alias_id, api_token_id FROM loans l WHERE x = \'private_name.reader_id\' AND y = :param_id /* hidden_id */ -- note_id"',
    'raw.php': '$query->whereRaw("r.reader_id = ? AND z = \'forbidden.reader_id\' /* fake.reader_id */");',
    'status.js': 'db.raw(\x60r.reader_id = \x24{dynamic_name.reader_id} AND s = "label.reader_id"\x60)',
    'unused.py': '# db.query("SELECT nope.reader_id FROM unrelated")',
    'message.ts': 'const text = "display.reader_id" // comment.reader_id',
  })
  const result = links(root, 'focus.py')
  assert.deepEqual(result.fields.map(f => f.name), ['reader_id'])
  assert.deepEqual(result.consumers, ['raw.php', 'status.js'])
  assert.deepEqual(result.fields[0].qualifiers, ['l', 'r'])
  assert.doesNotMatch(JSON.stringify(result), /alias_id|private_name|param_id|hidden_id|note_id|api_token_id|forbidden|dynamic_name|label|fake/)
})

test('bounded output exposes omissions and rejects invalid focus paths or field inputs', t => {
  const root = fixture(t, {
    'empty.ts': 'const a = 1',
    'fields.ts': Array.from({ length: 40 }, (_, n) => 'row.field' + n + '_id').join('\n'),
    'many.ts': Array.from({ length: 200 }, (_, n) => 'x' + n + '.field1_id').join('\n'),
  })
  const result = links(root, 'fields.ts', ['uncommon'])
  assert.equal(result.fields.length, 32)
  assert.equal(result.fields[0].hits, 0)
  assert.equal(result.incomplete, true)
  assert.match(result.warnings.join(' '), /Field limit.*Per-file match limit/)
  assert.deepEqual(links(root, 'empty.ts').fields, [])
  assert.equal(links(root, 'empty.ts').incomplete, true)
  assert.throws(() => links(root, '../fields.ts'))
  assert.throws(() => links(root, join(root, 'fields.ts')))
  assert.throws(() => links(root, 'fields.ts', ['not valid']))
  assert.throws(() => links(root, 'fields.ts', ['api_token_id']))
  assert.throws(() => links(root, 'fields.ts', Array(33).fill('x')))
})
