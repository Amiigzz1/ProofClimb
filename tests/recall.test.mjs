import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { journal } from '../skills/proofclimb/scripts/journal.mjs'
import { recall } from '../skills/proofclimb/scripts/recall.mjs'
import { fingerprint } from '../skills/proofclimb/scripts/panel.mjs'
import { mission } from '../skills/proofclimb/scripts/mission.mjs'

const cli = fileURLToPath(new URL('../skills/proofclimb/scripts/hc.mjs', import.meta.url))
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ranked lessons '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, 'app'), store = join(dir, 'archive')
  mkdirSync(root)
  mkdirSync(join(store, 'evidence'), { recursive: true })
  const save = (p, value) => writeFileSync(join(store, p), value)
  const change = (file, text) => writeFileSync(join(root, file), text)
  change('route.js', 'private-code')
  change('receipt.js', 'private-history')
  const go = (op, ...args) => journal(op, root, store, 'prod', ...args)
  function add(id, entry = {}, decision = 'accept', run) {
    save('evidence/' + id, 'private-evidence-' + id)
    save('journal-inbox.json', JSON.stringify({ entries: [{ id, kind: 'lesson', topic: 'transfer',
      summary: 'The worker chose West.', practice: 'Reproduce the move.', sources: ['route.js'],
      evidence: ['evidence/' + id], ...entry }] }))
    const row = go('add', ...(run ? [run] : [])).proposed.find(r => r.id === id)
    if (decision !== 'draft') go('review', id, row.basis, decision, 'private-reason',
      ...(entry.kind === 'decision' && decision === 'accept' ? ['private-owner'] : []))
  }
  const find = (...args) => recall(root, store, 'prod', ...args)
  return { root, store, save, change, add, find, dir }
}

test('coverage precedes score, exact source boosts topical rows and repeated terms count once', t => {
  const { add, find, root, store } = fixture(t)
  add('one', { topic: 'transfer', sources: ['receipt.js'] })
  add('two', { topic: 'transfer transfer' })
  add('both', { topic: 'history', practice: 'Compare Transfer receipt after replay.' })
  add('noise', { topic: 'transferred receipts', sources: ['receipt.js'] })
  const before = [fingerprint(store), fingerprint(root)]
  const result = find('a transfer AND receipt TRANSFER', '--file', 'receipt.js')
  assert.deepEqual(result.results.map(r => r.id), ['both', 'one', 'two'])
  assert.equal(result.terms, 2)
  assert.equal(result.excluded.unrelated, 1)
  assert.equal(result.results[0].coverage, 2)
  assert.deepEqual(result.results[0].hits, { practice: ['transfer', 'receipt'] })
  assert.equal(result.results[1].sameFile, true)
  assert.equal(result.results[1].score, 9)
  assert.equal(result.results[2].score, 5)
  assert.equal(find('route.js', '--file', 'route.js').matched, 0)
  assert.deepEqual([fingerprint(store), fingerprint(root)], before)
  assert.doesNotMatch(JSON.stringify(result), /private-/)
})

test('stable review-time ranking, Unicode terms and technical identifiers use whole tokens', async t => {
  const { add, find } = fixture(t)
  add('older', { topic: 'حِفظ الإيصال', practice: 'Review receiptDesk' })
  await new Promise(resolve => setTimeout(resolve, 20))
  add('recent', { topic: 'حفظ الإيصال', practice: 'Review receipt_desk' })
  const result = find('حفظ الإيصال')
  assert.deepEqual(result.results.map(r => r.id), ['recent', 'older'])
  assert.ok(result.results[0].reviewed > result.results[1].reviewed)
  assert.equal(find('receipt desk').matched, 2)
  assert.equal(find('حفظ', '--limit', '1').omitted, 1)
  assert.equal(find('حفظ', '--limit', '1').budgetHit, false)
  assert.equal(find('إيصال').matched, 0)
})

test('rejects wrong context, draft, archived and drifted records without falling back to an obsolete decision', t => {
  const { root, store, add, save, find, change } = fixture(t)
  add('old-policy', { kind: 'decision' })
  add('new-policy', { kind: 'decision', supersedes: 'old-policy' })
  add('proposal', {}, 'draft')
  add('discarded', {}, 'reject')
  const current = find('transfer')
  assert.deepEqual(current.results.map(r => r.id), ['new-policy'])
  assert.equal(current.excluded.archived, 2)
  assert.equal(current.excluded.proposed, 1)
  assert.doesNotMatch(JSON.stringify(current), /old-policy|proposal|discarded|private-owner/)
  const wrong = recall(root, store, 'stage', 'transfer')
  assert.equal(wrong.matched, 0)
  assert.equal(wrong.excluded.context, 2)
  save('evidence/new-policy', 'different observation')
  const drift = find('transfer')
  assert.deepEqual(drift.results, [])
  assert.equal(drift.excluded.stale, 1)
  add('separate', { sources: ['receipt.js'] })
  assert.equal(find('transfer').matched, 1)
  change('receipt.js', 'other receipt logic')
  assert.equal(find('transfer').matched, 0)
  assert.equal(find('transfer').excluded.stale, 2)
})

test('repeated failures require distinct topical evidence and disappear on expiry', t => {
  const { add, find, save } = fixture(t)
  let clock = Date.now()
  t.mock.method(Date, 'now', () => clock)
  const issue = { kind: 'failure', topic: 'transfer' }
  add('one', issue)
  save('evidence/alias', 'private-evidence-one')
  add('copy', { ...issue, evidence: ['evidence/alias'] })
  assert.equal(find('transfer').repeatedFailures, 0)
  add('two', { ...issue, summary: 'Duplicate reminder.', expires: new Date(clock + 60000).toISOString() })
  const report = find('transfer')
  assert.equal(report.repeatedFailures, 2)
  assert.equal(report.results.filter(r => r.distinctFailures === 2).length, 2)
  assert.equal(find('duplicate').repeatedFailures, 0)
  clock += 61000
  assert.equal(find('transfer').repeatedFailures, 0)
  assert.equal(find('transfer').excluded.stale, 1)
})

test('byte limits apply to complete UTF-8 envelopes including CLI newline and never cut evidence paths', t => {
  const { find, add, root, store } = fixture(t)
  const summary = 'مراجعة "أثر" '.repeat(35).trim()
  add('big', { topic: 'transfer', summary, practice: summary })
  add('small', { topic: 'return', summary: 'Repeat transfer' })
  const out = find('transfer', '--bytes', '840')
  assert.deepEqual(out.results.map(r => r.id), ['small'])
  assert.deepEqual(out.results[0].evidence, ['evidence/small'])
  assert.equal(out.budgetHit, true)
  assert.equal(out.omitted, 1)
  const full = find('transfer')
  assert.equal(full.results[0].summary, summary)
  for (const n of [512, 630, 900, 1024, full.bytes - 1, full.bytes, 8192]) {
    const result = find('transfer', '--bytes', String(n))
    assert.equal(Buffer.byteLength(JSON.stringify(result) + '\n'), result.bytes)
    assert.ok(result.bytes <= n)
    assert.equal(result.matched - result.results.length, result.omitted)
  }
  const r = spawnSync(process.execPath, [cli, 'recall', root, store, 'prod', 'transfer', '--bytes', '1024'])
  assert.equal(r.status, 0, r.stdout.toString())
  assert.ok(r.stdout.length <= 1024)
  assert.equal(JSON.parse(r.stdout).bytes, r.stdout.length)
})

test('historical mission records with local replays still stay outside current recall', t => {
  const { dir, root, add, change, find } = fixture(t)
  const before = process.env.CODEX_HOME
  process.env.CODEX_HOME = join(dir, 'home')
  t.after(() => {
    if (before === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = before
  })
  const run = join(dir, 'run')
  mkdirSync(run)
  const put = (file, text) => writeFileSync(join(run, file), text)
  put('tasks.json', JSON.stringify({ objective: 'Repair transfer', inputs: ['route.js'], tasks: [
    { id: 'source', kind: 'discover', accept: 'Find previous transfer destination.' },
    { id: 'repair', kind: 'implement', after: ['source'], writes: ['route.js'], accept: 'Restore the current branch.' }
  ] }))
  const step = (op, ...args) => mission(op, root, run, ...args)
  step('approve', step('init').planHash, 'Approved synthetic task')
  put('before.txt', 'East')
  step('finish', 'source', 'The previous route was East', 'before.txt')
  change('route.js', 'return West')
  put('after.txt', 'West')
  step('finish', 'repair', 'The new route was West', 'after.txt')
  add('replayed', { task: 'source' }, 'accept', run)
  assert.equal(find('transfer').excluded.historical, 1)
  assert.equal(find('transfer').matched, 0)
})

test('invalid arguments, wrong checkout and damaged records do not produce a ranked answer', t => {
  const { find, add, root, store, save } = fixture(t)
  add('entry')
  for (const args of [[''], ['the and'], ['transfer', '--limit', '0'], ['transfer', '--limit', '101'],
    ['transfer', '--bytes', '511'], ['transfer', '--bytes', '1024', '--bytes', '800'],
    ['transfer', '--file', '../route.js'], ['transfer', '--other', 'x'], ['transfer', '--limit']])
    assert.throws(() => find(...args))
  const second = fixture(t)
  assert.throws(() => recall(second.root, store, 'prod', 'transfer'), /checkout/)
  save('journal.json', readFileSync(join(store, 'journal.json'), 'utf8').replace('West', 'East'))
  assert.throws(() => recall(root, store, 'prod', 'transfer'), /damaged/)
})
