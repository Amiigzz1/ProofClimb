import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { fingerprint } from '../skills/proofclimb/scripts/panel.mjs'

const cli = fileURLToPath(new URL('../skills/proofclimb/scripts/hc.mjs', import.meta.url))
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'proofclimb coverage '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const dir of ['0', 'coverage']) mkdirSync(join(root, dir))
  const write = (path, data) => writeFileSync(join(root, path), JSON.stringify(data))
  const move = { id: 'move', changes: ['current'], preserves: ['original'],
    phases: ['before', 'after', 'later'], actors: ['a', 'b'] }
  const contract = {
    context: 'two teams, same reporting period',
    relations: {
      current: { source: 'member.team', writer: 'transfer', timing: 'live' },
      original: { source: 'record.team', writer: 'create', timing: 'at creation' }
    },
    surfaces: {
      list: { owner: 'visible', uses: ['current', 'original'], layer: 'execution' },
      queue: { owner: 'assigned', uses: ['current'], layer: 'execution' },
      total: { owner: 'aggregate', uses: ['original'], layer: 'execution' }
    },
    transitions: [move], questions: []
  }
  const rows = move.phases.flatMap(phase => move.actors.map(actor => {
    const queue = actor === (phase === 'before' ? 'a' : 'b')
    return { transition: 'move', phase, actor, layer: 'execution', file: 'result.json',
      values: { list: queue || actor === 'a', queue, total: Number(actor === 'a' || phase === 'later') } }
  }))
  const ledger = { revision: 'rev', context: contract.context, rows }
  write('0/result.json', rows)
  function check(expected = 2) {
    write('coverage.json', contract)
    write('coverage/0.json', ledger)
    const result = spawnSync(process.execPath, [cli, 'coverage', root, '0', 'rev'], { encoding: 'utf8' })
    assert.equal(result.status, expected, result.stdout + result.stderr)
    const report = JSON.parse(result.stdout)
    assert.equal(report.decision, expected ? 'pending' : 'covered')
    return report
  }
  return { root, contract, move, rows, ledger, write, check }
}

test('read-only coverage accepts false and zero and distinguishes surface differences', t => {
  const { root, write, contract, ledger, check } = fixture(t)
  write('coverage.json', contract)
  write('coverage/0.json', ledger)
  const before = fingerprint(root)
  const report = check(0)
  assert.equal(report.required, 18)
  assert.equal(report.covered, 18)
  assert.deepEqual(report.gaps, [])
  assert.ok(report.differences.length > 0)
  assert.equal(fingerprint(root), before)
})

test('one missing aggregate stays open even with a prediction or source reading', t => {
  const { rows, check } = fixture(t)
  const observation = { ...rows[3], values: { total: 0 } }
  delete rows[3].values.total
  for (const layer of [null, 'source', 'model']) {
    if (layer) rows.push({ ...observation, layer })
    const report = check()
    assert.equal(report.covered, 17)
    assert.equal(report.gaps.length, 1)
  }
  rows.push(observation)
  assert.equal(check(0).covered, 18)
})

test('an empty template covers no outcomes and preserves separate evidence layers', t => {
  const { root, contract, write, ledger, check } = fixture(t)
  contract.surfaces.total.layer = 'artifact'
  write('coverage.json', contract)
  const draft = spawnSync(process.execPath, [cli, 'coverage', root, '0', 'rev', '--template'], { encoding: 'utf8' })
  assert.equal(draft.status, 0, draft.stdout + draft.stderr)
  const template = JSON.parse(draft.stdout)
  assert.equal(template.context, ledger.context)
  assert.equal(template.revision, ledger.revision)
  assert.equal(template.rows.length, 12)
  assert.equal(template.rows.filter(r => r.layer === 'artifact' && r.values.total === null).length, 6)
  ledger.rows = template.rows
  assert.equal(check().gaps.length, 18)
})

test('two incompatible results for the same actor, phase and surface stay unresolved', t => {
  const { rows, write, check } = fixture(t)
  write('0/retry.json', { queue: true })
  rows.push({ ...rows[2], file: 'retry.json', values: { queue: true } })
  assert.equal(check().gaps.length, 1)
})

test('a second transfer path requires independent observations for all its phases', t => {
  const { move, contract, rows, check, write } = fixture(t)
  contract.transitions.push({ ...move, id: 'batch' })
  const partial = check()
  assert.equal(partial.required, 36)
  assert.equal(partial.covered, 18)
  const more = rows.map(r => ({ ...r, transition: 'batch', file: 'batch.json' }))
  write('0/batch.json', more)
  rows.push(...more)
  assert.equal(check(0).covered, 36)
})

test('a mismatched revision or context and unresolved product decisions prevent completion', t => {
  const { ledger, contract, check } = fixture(t)
  ledger.revision = 'earlier'
  check()
  ledger.revision = 'rev'
  ledger.context = 'different reporting period'
  check()
  ledger.context = contract.context
  contract.questions.push('Should totals follow the original or current team?')
  check()
})

test('duplicate transitions and undeclared relationship references are invalid', t => {
  const { contract, move, check } = fixture(t)
  contract.transitions.push(move)
  check()
  contract.transitions.pop()
  contract.surfaces.total.uses = ['unknown']
  check()
})

test('every observation needs an existing local file without linked directories', t => {
  const { root, rows, write, check } = fixture(t)
  mkdirSync(join(root, 'other'))
  write('other/result.json', { queue: true })
  symlinkSync(join(root, 'other'), join(root, '0', 'alias'), process.platform === 'win32' ? 'junction' : 'dir')
  for (const file of ['missing.json', '../other/result.json', 'alias/result.json']) {
    rows[0].file = file
    check()
  }
})
