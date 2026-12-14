#!/usr/bin/env node
// A small local lending system. Its receipts preserve the issuing desk when a member moves.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../../skills/proofclimb/scripts/hc.mjs', import.meta.url))
const context = 'Two library desks and one member with open loans'
const revision = 'library-v1'
const actors = ['west', 'east']
const phases = ['before', 'after', 'later']
const contract = {
  context,
  relations: {
    current: { source: 'member.desk', writer: 'move', timing: 'current membership' },
    original: { source: 'loan.issuingDesk', writer: 'lend', timing: 'at checkout' }
  },
  surfaces: {
    receipt: { owner: 'hasReceipt', uses: ['original'], layer: 'execution' },
    reminder: { owner: 'sendsReminder', uses: ['current'], layer: 'execution' },
    issued: { owner: 'issuedCount', uses: ['original'], layer: 'execution' }
  },
  transitions: [{ id: 'move', changes: ['current'], preserves: ['original'], phases, actors }],
  questions: []
}

function move(library, desk) { library.member.desk = desk }
function lend(library, book) { library.loans.push({ book, issuingDesk: library.member.desk }) }
function hasReceipt(library, desk) { return library.loans[0].issuingDesk === desk }
function sendsReminder(library, desk) { return library.member.desk === desk && library.loans.length > 0 }
function issuedCount(library, desk) { return library.loans.filter(loan => loan.issuingDesk === desk).length }

const run = mkdtempSync(join(tmpdir(), 'proofclimb-library-'))
const save = (file, data) => writeFileSync(join(run, file), JSON.stringify(data, null, 2) + '\n')
const rows = []
function check(expected, count) {
  save('coverage/0.json', { context, revision, rows })
  const result = spawnSync(process.execPath, [cli, 'coverage', run, '0', revision], { encoding: 'utf8' })
  if (result.error) throw result.error
  assert.equal(result.status, expected === 'covered' ? 0 : 2, result.stderr || result.stdout)
  const report = JSON.parse(result.stdout)
  assert.equal(report.decision, expected, result.stdout)
  assert.equal(report.required, 18, result.stdout)
  assert.equal(report.covered, count, result.stdout)
  assert.equal(report.gaps.length, 18 - count, result.stdout)
  return report
}

try {
  mkdirSync(join(run, '0'))
  mkdirSync(join(run, 'coverage'))
  save('coverage.json', contract)
  const library = { member: { desk: 'west' }, loans: [] }
  lend(library, 'Atlas')
  const before = structuredClone(library)
  move(library, 'east')
  const after = structuredClone(library)
  lend(library, 'Poems')
  const snapshots = { before, after, later: library }
  assert.deepEqual(after.loans, before.loans)

  for (const phase of phases) {
    for (const actor of actors) {
      const snapshot = snapshots[phase]
      const values = { receipt: hasReceipt(snapshot, actor), reminder: sendsReminder(snapshot, actor) }
      // Intentionally skip one consumer, even though every other observation is present.
      if (phase !== 'after' || actor !== 'east') values.issued = issuedCount(snapshot, actor)
      const file = phase + '-' + actor + '.json'
      save('0/' + file, { snapshot, actor, values })
      rows.push({ transition: 'move', phase, actor, layer: 'execution', values, file })
    }
  }
  const missing = check('pending', 17).gaps[0]
  assert.equal(missing.reason, 'missing')
  assert.deepEqual([missing.phase, missing.actor, missing.surface], ['after', 'east', 'issued'])
  console.log('Missing    17/18 pending. How many loans did East issue immediately after the move?')

  const omitted = rows.find(row => row.phase === 'after' && row.actor === 'east')
  const prediction = { issued: 0 }
  save('0/prediction.json', { prediction, assumption: 'Moving the member leaves the issuing desk unchanged.' })
  rows.push({ ...omitted, layer: 'model', values: prediction, file: 'prediction.json' })
  assert.equal(check('pending', 17).gaps[0].reason, 'wrong layer')
  console.log('Model      17/18 pending. Even a correct prediction needs an execution result.')

  omitted.values.issued = issuedCount(after, omitted.actor)
  save('0/' + omitted.file, { snapshot: after, actor: omitted.actor, values: omitted.values })
  assert.deepEqual(rows.filter(row => row.layer === 'execution').map(row => row.values), [
    { receipt: true, reminder: true, issued: 1 }, { receipt: false, reminder: false, issued: 0 },
    { receipt: true, reminder: false, issued: 1 }, { receipt: false, reminder: true, issued: 0 },
    { receipt: true, reminder: false, issued: 1 }, { receipt: false, reminder: true, issued: 1 }
  ])
  const complete = check('covered', 18)
  const east = complete.differences.find(d => d.phase === 'after' && d.actor === 'east')
  assert.deepEqual(east.values, { receipt: false, reminder: true })
  console.log('Execution  18/18 covered for this fixture. West keeps the first receipt. East sends reminders.')
  console.log('Later      East issued 0 at the move and 1 after the next checkout. West still issued 1.')
} finally {
  rmSync(run, { recursive: true, force: true })
}
