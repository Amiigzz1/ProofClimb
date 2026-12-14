import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { behavior, generate } from '../skills/proofclimb/scripts/behavior.mjs'
import { runtime } from '../skills/proofclimb/scripts/runtime.mjs'

const scripts = fileURLToPath(new URL('../skills/proofclimb/scripts/', import.meta.url))
const examples = fileURLToPath(new URL('../examples/behavior/', import.meta.url))
const fixture = join(examples, 'fixture.json')
const candidate = join(examples, 'candidate.json')
const broken = join(examples, 'broken.json')
const python = ['python3', 'python'].find(p =>
  spawnSync(p, ['-I', '-B', '-c', 'import sqlite3, sys; assert sys.version_info >= (3, 9)']).status === 0)
const sqlite = { skip: python ? false : 'Python 3.9+ with SQLite unavailable' }

function files(t) {
  const dir = mkdtempSync(join(tmpdir(), 'behavior # '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  function save(name, object) {
    const path = join(dir, name)
    writeFileSync(path, typeof object === 'string' ? object : JSON.stringify(object))
    return path
  }
  return { dir, save, input: JSON.parse(readFileSync(fixture)), patch: JSON.parse(readFileSync(candidate)) }
}

function cli(status, ...args) {
  const child = spawnSync(process.execPath, [join(scripts, 'behavior.mjs'), ...args], { encoding: 'utf8' })
  assert.equal(child.status, status, child.stdout + child.stderr)
  return JSON.parse(child.stdout)
}

test('composite relations, cascade behavior, indexes and generated columns are visible without DDL or values', sqlite, t => {
  const { save } = files(t)
  const template = {
    version: 1,
    schema: [
      'CREATE TABLE accounts (site TEXT, id INTEGER, PRIMARY KEY (site, id))',
      'CREATE TABLE logs (entry INTEGER PRIMARY KEY, site TEXT, user_id INTEGER, value INTEGER DEFAULT 70009, '
        + 'amount INTEGER GENERATED ALWAYS AS (2 * value), FOREIGN KEY(site, user_id) '
        + 'REFERENCES accounts(site, id) ON DELETE CASCADE ON UPDATE RESTRICT)',
      'CREATE UNIQUE INDEX partial_log ON logs (site, user_id DESC) WHERE value > 70009'
    ],
    seed: ["INSERT INTO accounts VALUES ('PRIVATE_DEFAULT', 20)"]
  }
  const result = cli(0, 'schema', save('db.json', template))
  assert.equal(result.decision, 'mapped')
  assert.equal(result.schema.relations.length, 1)
  assert.deepEqual(result.schema.relations[0], { source: 'logs', target: 'accounts',
    columns: [{ source: 'site', target: 'site' }, { source: 'user_id', target: 'id' }],
    onDelete: 'CASCADE', onUpdate: 'RESTRICT' })
  const log = result.schema.tables.find(t => t.name === 'logs')
  assert.equal(log.columns.at(-1).generated, true)
  assert.equal(log.columns[0].primaryKey, 1)
  assert.equal(log.indexes[0].unique, true)
  assert.equal(log.indexes[0].keys[1].descending, true)
  assert.equal(log.indexes[0].partial, true)
  assert.doesNotMatch(JSON.stringify(result), /CREATE|70009|PRIVATE_DEFAULT/)
})

test('isolated transitions distinguish attempted triggers, rollback, committed effects and delayed readers', sqlite, () => {
  const result = cli(0, 'run', fixture, candidate)
  assert.equal(result.layer, 'model')
  assert.equal(result.decision, 'pass')
  assert.ok(result.complete)
  assert.deepEqual(result.unknowns, [])
  assert.equal(Object.keys(result.checks).length, 6)
  assert.equal(result.schema.objects.length, 2)
  assert.deepEqual(result.coverage, { scenarios: 2, transitions: 4, decided: 9, observations: 9, objectsNotSeen: [] })
  const [move, invalid, notify, control] = result.steps
  assert.deepEqual(move.candidate.changes, [
    { table: 'members', removed: 1, added: 1 },
    { table: 'moves', removed: 0, added: 1 }
  ])
  assert.ok(move.candidate.attempts.some(e => e.via === 'after_move' && e.op === 'insert'))
  assert.ok(invalid.candidate.attempts.some(e => e.table === 'moves'))
  assert.equal(invalid.candidate.boundaries.at(-1), 'ROLLBACK')
  assert.deepEqual(invalid.candidate.changes, [])
  assert.equal(notify.candidate.boundaries.at(-1), 'COMMIT')
  assert.ok(notify.candidate.attempts.some(e => e.via === 'routing'))
  assert.deepEqual(notify.differences, [{ table: 'reminders', removed: 1, added: 1 }])
  assert.ok(notify.rules.some(r => r.id === 'current_desk' && r.differs && r.result))
  assert.deepEqual(control.differences, [])
  assert.doesNotMatch(JSON.stringify(result), /UPDATE members|SELECT|INSERT INTO|NEW\.|OLD\./)
  const bad = cli(1, 'run', fixture, broken)
  assert.notEqual(bad.revision, result.revision)
  assert.equal(bad.oracle, result.oracle)
  assert.equal(bad.checks.current_desk, true)
  assert.equal(bad.checks.keep_receipts, false)
  assert.deepEqual(bad.steps[0].unexpected, ['loans'])
  assert.equal(bad.decision, 'fail')
})

test('an unresolved business decision stays unknown even when an alternative matches', sqlite, t => {
  const { save, dir, input } = files(t)
  input.rules.push({ id: 'recipient_policy', query: 'SELECT * FROM reminders', policy: 'open' })
  const file = save('open.json', input)
  const report = cli(2, 'run', file, candidate)
  assert.deepEqual(report.unknowns, ['recipient_policy'])
  assert.equal(report.checks.recipient_policy, null)
  assert.deepEqual(report.failures, [])
  assert.equal(report.decision, 'pending')
  assert.equal(report.complete, false)
  assert.throws(() => generate(file, candidate, join(dir, 'open.test.mjs')), /unknown/)
  assert.deepEqual(readdirSync(dir), ['open.json'])
})

test('conflicting approvals on one observation leave both policy claims unresolved', sqlite, t => {
  const { save, input } = files(t)
  const rule = input.rules.find(r => r.id === 'current_desk')
  input.rules.push({ ...rule, id: 'other_team', authority: 'competing_plan', expect: [[10, 1]] })
  const report = behavior(save('conflict.json', input), candidate)
  assert.equal(report.decision, 'pending')
  assert.deepEqual(report.unknowns, ['current_desk', 'other_team'])
  assert.equal(report.steps[2].rules.filter(r => r.conflict).length, 2)
  assert.equal(report.coverage.observations - report.coverage.decided, 2)
})

test('an unresolved step cannot hide a confirmed failure of the same rule elsewhere', sqlite, t => {
  const { save, input } = files(t)
  const rule = input.rules.find(r => r.id === 'current_desk')
  input.rules.push({ ...rule, id:'other_team', authority:'alternate_plan', expect:[[10,1]] })
  rule.after = ['worker','control']
  const result = behavior(save('mixed.json',input),candidate)
  assert.equal(result.decision,'pending')
  assert.ok(result.unknowns.includes('current_desk'))
  assert.ok(result.failures.includes('current_desk'))
  assert.equal(result.steps.at(-1).rules.find(row => row.id === 'current_desk').result,false)
})

test('a deferred foreign-key violation rolls back trigger writes and every earlier statement', sqlite, t => {
  const { save, input, patch } = files(t)
  input.schema[1] = input.schema[1].replace('ON UPDATE CASCADE', 'ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED')
  for (const ops of [input.baseline, patch.operations]) {
    ops.move.unshift('UPDATE members SET desk_id = 2 WHERE id = 4 AND :desk = 99')
  }
  input.scenarios[0].steps[1].expect = 'constraint'
  const result = behavior(save('deferred.json', input), save('deferred-candidate.json', patch))
  assert.equal(result.decision, 'pass')
  const step = result.steps[1].candidate
  assert.deepEqual(step.boundaries, ['BEGIN', 'COMMIT', 'ROLLBACK'])
  assert.deepEqual(step.changes, [])
  assert.ok(step.attempts.some(d => d.via === 'after_move'))
})

test('a correct first row cannot hide a second affected row or a transaction that did not commit', sqlite, t => {
  const { save, input, patch } = files(t)
  const desk = input.rules.find(r => r.id === 'current_desk')
  desk.query += ' WHERE loan_id = 10'
  patch.operations.send.push('INSERT INTO reminders SELECT 11, 1 WHERE :loan = 10')
  const caseFile = save('case.json', input)
  const wrong = behavior(caseFile, save('bad.json', patch))
  assert.equal(wrong.checks.current_desk, true)
  assert.equal(wrong.checks.pc_effects, false)
  assert.deepEqual(wrong.steps[2].unexpected, ['reminders'])
  patch.operations.send[1] = 'INSERT INTO reminders VALUES (:loan, 1)'
  const rolled = behavior(caseFile, save('bad.json', patch))
  assert.equal(rolled.checks.pc_transactions, false)
  assert.deepEqual(rolled.steps[2].candidate.changes, [])
  assert.equal(rolled.steps[2].transactionOk, false)
})

test('undeclared rules, unsafe statements and malformed input stay inconclusive and hide their payload', sqlite, t => {
  const { save, input, patch } = files(t)
  input.rules.push({ ...input.rules[0] })
  const duplicate = cli(2, 'run', save('duplicate.json', input), candidate)
  assert.equal(duplicate.decision, 'pending')
  const invalid = cli(2, 'run', save('bad.json', '{"PRIVATE_VALUE"'), candidate)
  assert.doesNotMatch(JSON.stringify(invalid), /PRIVATE_VALUE/)
  for (const sql of ['COMMIT', 'DROP TABLE loans', "SELECT 'PRIVATE_VALUE' FROM missing"]) {
    patch.operations.send = [sql]
    const result = behavior(fixture, save('invalid.json', patch))
    assert.equal(result.decision, 'pending')
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_VALUE|DROP TABLE|COMMIT/)
  }
  input.rules.pop()
  input.rules[0].query = 'WITH bad AS (SELECT 1) DELETE FROM loans RETURNING id'
  assert.equal(behavior(save('probe.json', input), candidate).decision, 'pending')
  input.rules[0].query = 'SELECT id FROM loans'
  input.rules[0].after = ['unobserved']
  assert.equal(behavior(save('missing.json', input), candidate).decision, 'pending')
})

test('generate a replayable regression suite that pins its oracle and follows candidate edits', sqlite, t => {
  const { dir, input, save } = files(t)
  const model = save('model #1.json', input)
  const patch = save('candidate.json', readFileSync(broken, 'utf8'))
  const suite = join(dir, 'replay.test.mjs')
  const generated = cli(0, 'generate', model, patch, suite)
  assert.equal(generated.comparison, 'fail')
  assert.equal(generated.tests, 7)
  assert.doesNotMatch(readFileSync(suite, 'utf8'), /INSERT|SELECT|UPDATE/)
  assert.equal(cli(2, 'generate', model, patch, suite).decision, 'pending')
  function replay() {
    return spawnSync(process.execPath, [suite], { cwd: dir, encoding: 'utf8' })
  }
  const red = replay()
  assert.equal(red.status, 1)
  assert.match(red.stdout, /keep_receipts/)
  save('candidate.json', readFileSync(candidate, 'utf8'))
  const green = replay()
  assert.equal(green.status, 0, green.stdout + green.stderr)
  input.rules[0].query = 'SELECT id FROM loans'
  save('model #1.json', input)
  const stale = replay()
  assert.equal(stale.status, 1)
  assert.match(stale.stderr + stale.stdout, /Reviewed fixture changed/)
})

test('the Python observer records a real application callback and leaves an unfinished transaction pending', sqlite, () => {
  const script = [
    'import sqlite3, json, sys',
    'sys.path.insert(0, sys.argv[1])',
    'from behavior_runtime import observe, runtime_events',
    'db = sqlite3.connect(":memory:", cached_statements=0)',
    'db.execute("CREATE TABLE invoice(id INTEGER PRIMARY KEY, memo TEXT)")',
    'db.execute("CREATE TABLE history(invoice_id INTEGER)")',
    'db.execute("CREATE TRIGGER log_insert AFTER INSERT ON invoice BEGIN INSERT INTO history VALUES(NEW.id); END")',
    'def save(memo):',
    '    db.execute("INSERT INTO invoice(memo) VALUES(?)", (memo,))',
    '    db.commit()',
    'with observe(db, "save") as first:',
    '    save("PRIVATE_ROW")',
    'with observe(db, "edit") as last:',
    '    db.execute("UPDATE invoice SET memo = NULL")',
    'assert db.in_transaction',
    'db.rollback()',
    'assert db.execute("SELECT memo FROM invoice").fetchone() == ("PRIVATE_ROW",)',
    'print(json.dumps([first,last,runtime_events(first, "a"*64, "app.py")]))'
  ].join('\n')
  const result = spawnSync(python, ['-I', '-B', '-c', script, scripts], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.doesNotMatch(result.stdout, /PRIVATE_ROW|INSERT|UPDATE/)
  const [saved, pending, events] = JSON.parse(result.stdout)
  assert.equal(saved.status, 'settled')
  assert.ok(saved.attempts.some(entry => entry.via === 'log_insert'))
  assert.deepEqual(saved.changes.map(r => r.table), ['history', 'invoice'])
  assert.equal(pending.status, 'pending')
  assert.equal(pending.changes, undefined)
  const compared = runtime({ revision: 'a'.repeat(64), nodes: [{ id: 'file:app.py', kind: 'file' },
    { id: 'table:invoice', label: 'invoice', kind: 'table' }], edges: [
    { from: 'file:app.py', to: 'table:invoice', kind: 'write', line: 4 }
  ] }, events)
  assert.equal(compared.decision, 'pending')
  assert.ok(compared.unexpected.some(e => e.target === 'history' && e.changed))
  assert.ok(compared.observed.some(e => e.target === 'invoice' && e.lines[0] === 4 && e.changed))
})
