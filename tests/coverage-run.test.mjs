import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { run } from '../skills/proofclimb/scripts/run.mjs'
import { coverage } from '../skills/proofclimb/scripts/coverage.mjs'

const cli = fileURLToPath(new URL('../skills/proofclimb/scripts/hc.mjs', import.meta.url))
function hc(code, ...args) {
  const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })
  assert.equal(r.status, code, r.stdout + r.stderr)
  return JSON.parse(r.stdout)
}

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'hc-transfer-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = join(base, 'app'), dir = join(base, 'evidence')
  mkdirSync(root)
  const write = (path, data) => writeFileSync(join(dir, path), JSON.stringify(data))
  const read = path => JSON.parse(readFileSync(join(dir, path), 'utf8'))
  const change = code => writeFileSync(join(root, 'move.js'), 'member.team_id = ' + code)
  change('1')
  writeFileSync(join(root, 'totals.sql'), 'SELECT item.team_id FROM item')
  const scope = hc(0, 'start', root, dir, 'move.js', 'totals.sql')
  const contract = {
    context: 'test transfer',
    relations: {
      live: { source: 'member.team_id', writer: 'move.js:1', timing: 'live' },
      atIssue: { source: 'item.team_id', writer: 'issued', timing: 'at issue' }
    },
    surfaces: {
      queue: { owner: 'queue', uses: ['live'], layer: 'execution' },
      total: { owner: 'totals.sql:1', uses: ['atIssue'], layer: 'execution' }
    },
    transitions: [{ id: 'move', changes: ['live'], preserves: ['atIssue'], phases: ['before','after'], actors: ['old'] }],
    targets: [{ transition: 'move', phase: 'after', actor: 'old', surface: 'queue', value: false }]
  }
  write('plan.json', { objective: 'Move current queue', budget: 3, coverage: true,
    goals: ['queueMoved'], guards: ['input'], proof: { queueMoved: 'execution', input: 'execution' } })
  const packet = () => hc(0, 'packet', root, dir)
  const save = (p, moved, total = 1) => {
    const ledger = read(p.coverage)
    for (const row of ledger.rows) {
      row.values.queue = row.phase === 'before' || !moved
      row.values.total = row.phase === 'before' ? 1 : total
      row.file = 'data.json'
    }
    write(p.id + '/data.json', ledger.rows)
    write(p.coverage, ledger)
    const trace = read(p.trace)
    for (const row of trace.observations) {
      row.result = row.check === 'queueMoved' ? moved : true
      row.file = 'data.json'
    }
    write(p.trace, trace)
    return ledger
  }
  const record = p => run('record', dir, p.id, p.base, p.revision)
  return { root, dir, scope, contract, change, packet, save, record, read, write }
}

test('missing coverage and untested side effects cannot pass a scoped run, even with green checks', t => {
  const { root, dir, contract, packet, save, record, change, write } = fixture(t)
  assert.equal(run('status', dir).decision, 'pending')
  write('coverage.json', contract)
  const p = packet()
  assert.equal(p.required, 4)
  const ledger = save(p, false)
  delete ledger.rows[1].values.total
  write(p.coverage, ledger)
  assert.equal(record(p).decision, 'pending')
  save(p, false)
  assert.equal(record(p).decision, 'baseline')
  write('tasks.json', { tasks: [
    { id: 'verify', kind: 'discover', accept: 'Check the current queue',
      trace: { id: '0', revision: p.revision, expect: { queueMoved: false } } },
    { id: 'change', kind: 'implement', after: ['verify'], writes: ['move.js'], accept: 'Move the queue only' }
  ] })
  assert.equal(hc(0, 'ready', root, dir, 'change').decision, 'ready')
  change('2')
  const q = packet()
  save(q, true, 0)
  const loss = record(q)
  assert.equal(loss.decision, 'reject')
  assert.deepEqual(loss.failedGoals, [])
  assert.deepEqual(loss.failedGuards, [])
  assert.match(loss.coverage.mismatches[0], /total/)
  change('3')
  const fix = packet()
  save(fix, true)
  assert.equal(record(fix).decision, 'keep')
  assert.equal(run('status', dir).phase, 'complete')
  write('coverage.json', { ...contract, targets: [] })
  assert.equal(run('status', dir).decision, 'pending')
})

test('a trace marked green cannot override an unmet target, and coverage evidence is replayed', t => {
  const { dir, contract, packet, save, record, change, write } = fixture(t)
  write('coverage.json', contract)
  const p = packet()
  save(p, false)
  record(p)
  change('2')
  const next = packet()
  const ledger = save(next, true)
  ledger.rows[1].values.queue = true
  write(next.coverage, ledger)
  assert.equal(record(next).decision, 'reject')
  ledger.rows[1].values.queue = false
  write(next.coverage, ledger)
  assert.equal(run('status', dir).decision, 'pending')
  unlinkSync(join(dir, 'coverage.json'))
  assert.equal(run('status', dir).decision, 'pending')
})

test('an attached discovery flags disconnected consumers, same-name relationships and stale source hashes', t => {
  const { root, dir, contract, write, change, scope } = fixture(t)
  const outline = hc(0, 'outline', root, 'move.js')
  assert.deepEqual(outline.consumers, [])
  assert.deepEqual(outline.dataConsumers, ['totals.sql'])
  assert.ok(outline.draft.tasks.find(t => t.id === 'change').after.includes('relationships'))
  const leads = hc(0, 'links', root, 'move.js')
  write('links.json', leads)
  const check = () => coverage(dir, '0', scope.revision).outstanding
  const limited = structuredClone(contract)
  delete limited.relations.atIssue
  delete limited.surfaces.total
  limited.transitions[0].preserves = []
  limited.reviewed = { scan: 'Checked SQL table and application variable names' }
  write('coverage.json', limited)
  assert.deepEqual(check().sort(), ['Consumer totals.sql', 'Field item.team_id'])
  write('coverage.json', { ...contract, reviewed: limited.reviewed })
  assert.deepEqual(check(), [])
  change('2')
  write('links.json', hc(0, 'links', root, 'move.js'))
  assert.match(check().join(' '), /Stale discovery/)
})
