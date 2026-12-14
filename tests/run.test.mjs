import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { evaluate } from '../examples/permissions/evaluate.mjs'
import { run } from '../skills/proofclimb/scripts/run.mjs'

const plan = JSON.parse(readFileSync(new URL('../skills/proofclimb/assets/plan.json', import.meta.url)))
const script = fileURLToPath(new URL('../skills/proofclimb/scripts/run.mjs', import.meta.url))
const save = (path, data) => writeFileSync(path, JSON.stringify(data))
const metric = { name: 'duration_ms', direction: 'min', target: 100, tolerance: 3 }

function setup(t, specification = plan) {
  const dir = mkdtempSync(join(tmpdir(), 'proofclimb-run-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  save(join(dir, 'plan.json'), specification)
  function prepare(id, checks, samples) {
    const location = join(dir, id)
    mkdirSync(location, { recursive: true })
    if (checks) save(join(location, 'checks.json'), checks)
    if (samples) save(join(location, 'samples.json'), samples)
  }
  const record = (id, base = '-') => run('record', dir, id, base, 'revision-' + id)
  const status = () => run('status', dir)
  return { dir, prepare, record, status }
}

test('CLI rejects presentation alone and accepts the complete business rule from the same baseline', t => {
  const { dir, prepare } = setup(t)
  function cli(code, ...args) {
    const r = spawnSync(process.execPath, [script, 'record', dir, ...args], { encoding: 'utf8' })
    assert.equal(r.status, code, r.stdout + r.stderr)
    return JSON.parse(r.stdout)
  }
  prepare('0', evaluate('baseline'))
  prepare('1', evaluate('ui-only'))
  prepare('2', evaluate('candidate'))
  assert.equal(cli(0, '0', '-', 'original').phase, 'active')
  const lost = cli(1, '1', '0', 'partial')
  assert.deepEqual(lost.failedGoals, ['publish-decision'])
  assert.equal(lost.keptRevision, 'original')
  assert.equal(cli(2, '2', '1', 'full').decision, 'pending')
  const won = cli(0, '2', '0', 'full')
  assert.equal(won.phase, 'complete')
  assert.equal(won.losses, 0)
  assert.equal(won.kept, '2')
  assert.equal(cli(2, '3', '2', 'extra').decision, 'pending')
})

test('a preview is read-only, missing evidence consumes no attempts, a red guard vetoes success', t => {
  const { dir, prepare, record, status } = setup(t)
  const changes = evaluate('candidate')
  prepare('0', { ...evaluate('baseline'), 'draft-edit': false })
  assert.equal(record('0').decision, 'pending')
  prepare('0', evaluate('baseline'))
  assert.equal(run('check', dir, '0', '-', 'r0').decision, 'baseline')
  assert.ok(!existsSync(join(dir, 'log')))
  record('0')
  for (const value of [null, undefined, 1, 'true']) {
    prepare('1', { ...changes, 'editor-publish': value })
    assert.equal(record('1', '0').decision, 'pending')
    assert.equal(status().remaining, 4)
  }
  prepare('1', { ...changes, 'editor-publish': false })
  assert.deepEqual(record('1', '0').failedGuards, ['editor-publish'])
  prepare('2', changes)
  assert.equal(record('2', '0').decision, 'keep')
})

test('the budget, two-loss pause and already-satisfied target all stop further decisions', t => {
  for (const [budget, phase] of [[1, 'budget'], [4, 'pause']]) {
    const { prepare, record, status } = setup(t, { ...plan, budget })
    prepare('0', evaluate('baseline'))
    record('0')
    for (const id of ['1', '2', '3']) {
      prepare(id, evaluate('ui-only'))
      record(id, '0')
    }
    assert.equal(status().phase, phase)
    assert.equal(status().losses, Math.min(budget, 2))
  }
  const { prepare, record } = setup(t)
  prepare('0', evaluate('candidate'))
  assert.equal(record('0').phase, 'complete')
})

test('changed evidence or plan cannot silently alter earlier decisions', t => {
  const { dir, prepare, record, status } = setup(t)
  prepare('0', evaluate('baseline'))
  record('0')
  save(join(dir, 'plan.json'), { ...plan, guards: [] })
  assert.equal(status().decision, 'pending')
  save(join(dir, 'plan.json'), plan)
  prepare('0', evaluate('candidate'))
  assert.equal(status().decision, 'pending')
})

test('compare medians beyond the noise floor against the most recent winner', t => {
  const { prepare, record } = setup(t, { ...plan, goals: [], guards: [], metric })
  prepare('0', null, [149, 151, 150])
  assert.equal(record('0').metric.noise, 3)
  prepare('1', null, [147, 147, 148])
  assert.equal(record('1', '0').decision, 'reject')
  prepare('2', null, [131, 129, 130])
  assert.equal(record('2', '0').decision, 'keep')
  prepare('3', null, [129, 128, 127])
  assert.equal(record('3', '0').decision, 'pending')
  assert.equal(record('3', '2').decision, 'reject')
  for (const samples of [[80, 87, 85], [90], [90, 90, 90, 90, 90], [90, '90', 90]]) {
    prepare('4', null, samples)
    assert.equal(record('4', '2').decision, 'pending')
  }
  prepare('4', null, [100, 101, 99])
  assert.equal(record('4', '2').phase, 'complete')
})

test('higher is better uses baseline spread when larger than tolerance', t => {
  const { prepare, record } = setup(t, { ...plan, metric: { ...metric, direction: 'max' } })
  prepare('0', evaluate('baseline'), [75, 80, 85])
  assert.equal(record('0').metric.noise, 10)
  prepare('1', evaluate('candidate'), [90, 91, 89])
  assert.equal(record('1', '0').decision, 'reject')
  prepare('2', evaluate('candidate'), [104, 100, 102])
  assert.equal(record('2', '0').phase, 'complete')
})

test('scoped revision is stable across argument order and detects additions, edits and removal', t => {
  const { dir } = setup(t)
  const rev = () => run('revision', dir, 'plan.json', 'new.txt').revision
  const original = rev()
  assert.match(original, /^[a-f0-9]{64}$/)
  assert.equal(run('revision', dir, 'new.txt', 'plan.json').revision, original)
  writeFileSync(join(dir, 'unrelated.txt'), 'untracked')
  assert.equal(rev(), original)
  const file = join(dir, 'new.txt')
  writeFileSync(file, '')
  const empty = rev()
  assert.notEqual(empty, original)
  writeFileSync(file, 'updated')
  assert.notEqual(rev(), empty)
  rmSync(file)
  assert.equal(rev(), original)
  for (const path of ['../other', '.', 'missing']) {
    assert.equal(run('revision', dir, path).decision, 'pending')
  }
})

test('bad plans and unrecognized check names are pending', t => {
  for (const modification of [{ goals: ['editor-publish'] }, { panel: 'false' },
    { goals: [], guards: [] }, { budget: 0 }, { goasl: [] }, { metric: { ...metric, target: null } }]) {
    const { status } = setup(t, { ...plan, ...modification })
    assert.equal(status().decision, 'pending')
  }
  const { prepare, record } = setup(t)
  prepare('0', { ...evaluate('baseline'), surprise: false })
  assert.equal(record('0').decision, 'pending')
})
