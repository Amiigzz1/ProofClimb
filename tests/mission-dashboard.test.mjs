import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { htmlDashboard, readDashboard } from '../skills/proofclimb/scripts/dashboard.mjs'

const snapshot = html => JSON.parse(html.match(/<script type="application\/json" id="snapshot">(.+)<\/script>/)[1])

test('mission progress survives dashboard export without approval notes or evidence contents', t => {
  const dir = mkdtempSync(join(tmpdir(), 'mission dashboard '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const board = {
    objective: 'Keep the receipt', status: 'running', active: 'fix', next: 'test', complete: false,
    revision: 'abc123', sourceChecked: true, changed: [],
    phases: [{ id:'discover', title:'Review the current rule' }, { id:'implement', title:'Patch' }, { id:'verify', title:'Read back' }],
    tasks: [
      { id:'trace', phase:'discover', state:'done', observed:'Old address reproduced', evidence:['trace.txt'] },
      { id:'fix', phase:'implement', state:'active', priority:2, accept:'Receipt unchanged',
        action:'Change the routing rule', check:'Read the receipt', rollback:'Restore the rule',
        checkpoint:'Rule saved </script>', risks:['Historical rewrites'], after:['trace'] },
      { id:'test', phase:'verify', state:'waiting', after:['fix'] }
    ]
  }
  writeFileSync(join(dir, 'trace.txt'), 'PRIVATE_RAW')
  writeFileSync(join(dir, 'board.json'), JSON.stringify({ ...board, approval:'PRIVATE_APPROVAL', tasks: [
    { ...board.tasks[0], evidence:['trace.txt', '../PRIVATE_OUTSIDE', { text:'PRIVATE_BODY' }], digest:'PRIVATE_HASH' },
    { ...board.tasks[1], evidence:'PRIVATE_LOG' }, { ...board.tasks[2], checkpoint:{ note:'PRIVATE_NOTE' } }
  ] }))
  for (const ar of [true, false]) {
    const html = htmlDashboard(readDashboard(dir), ar)
    assert.doesNotMatch(html, /PRIVATE_/)
    assert.equal(html.match(/<\/script>/g).length, 2)
    assert.deepEqual(snapshot(html).board, board)
  }
})

test('mission-only summaries stay out of legacy task snapshots and scoped reports', () => {
  const row = { id:'trace', state:'done', observed:'PRIVATE_LOG', evidence:['PRIVATE_PATH'] }
  const html = htmlDashboard({ board:{ tasks:[row] }, report:{ tasks:[row] } })
  assert.doesNotMatch(html, /PRIVATE_/)
  assert.deepEqual(snapshot(html).board.tasks, [{ id:'trace', state:'done' }])
})

test('a live mission replaces a missing or interrupted cache while other snapshots stay validated', t => {
  const dir = mkdtempSync(join(tmpdir(), 'mission cache '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const board = { status:'review', active:'fix', changed:['lookup.mjs'], tasks:[{ id:'fix', state:'stale' }] }
  const live = { board:{ ...board, approval:'PRIVATE_APPROVAL' } }
  assert.deepEqual(readDashboard(dir, live), { board })
  writeFileSync(join(dir, 'board.json'), '{"status":')
  assert.throws(() => readDashboard(dir), /board.json/)
  writeFileSync(join(dir, 'team.json'), '{"agents":[]}')
  assert.deepEqual(readDashboard(dir, live), { board, team:{ agents:[] } })
  writeFileSync(join(dir, 'team.json'), '{"agents":')
  assert.throws(() => readDashboard(dir, live), /team.json/)
})
