import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { assessPanel } from '../skills/proofclimb/scripts/panel.mjs'
import { run } from '../skills/proofclimb/scripts/run.mjs'

const cli = fileURLToPath(new URL('../skills/proofclimb/scripts/panel.mjs', import.meta.url))
const save = (file, value) => writeFileSync(file, JSON.stringify(value))

// Synthetic reviewers inspect the supplied labels without access to the blind mapping.
function respond({ folder, kind, reply }) {
  const packet = basename(folder)
  const clear = side => readFileSync(join(folder, side, 'label.txt'), 'utf8') === 'Save draft'
  if (kind === 'compare') {
    save(reply, { packet, pick: clear('A') ? 'A' : 'B', why: 'Save draft names the outcome.' })
  } else {
    const score = clear('capture') ? 10 : 6
    save(reply, { packet, scores: { clarity: score, overall: score }, verdict: 'Reviewed the action label.',
      findings: score === 10 ? [] : [{ severity: 'medium', evidence: 'label.txt', issue: 'Unclear outcome' }] })
  }
}

function fixture(t, preservesText = true) {
  const root = mkdtempSync(join(tmpdir(), 'proofclimb-combined-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const panel = join(root, 'panel')
  const config = join(root, 'judges.json')
  save(config, { judges: ['ada', 'cy'], criteria: ['clarity'], brief: 'Does the button explain the action?' })
  save(join(root, 'plan.json'), { objective: 'Make saving drafts clear and reliable', budget: 3,
    goals: ['persists'], guards: ['preservesText'], panel: true })
  function prepare(id, label, checks, ...args) {
    const dir = join(root, id)
    mkdirSync(dir)
    writeFileSync(join(dir, 'label.txt'), label)
    save(join(dir, 'checks.json'), checks)
    return JSON.parse(execFileSync(process.execPath, [cli, ...args, dir], { encoding: 'utf8' })).jobs
  }
  prepare('0', 'Continue', { persists: false, preservesText: true }, 'start', panel, config).forEach(respond)
  assert.equal(run('record', root, '0', '-', 'initial').decision, 'baseline')
  const jobs = prepare('1', 'Save draft', { persists: true, preservesText }, 'round', panel, '1', '0')
  return { root, panel, jobs, record: () => run('record', root, '1', '0', 'draft-save') }
}

test('a missing vote costs no round, then a mixed win completes and replay detects revised feedback', t => {
  const { root, jobs, record } = fixture(t)
  const late = jobs.pop()
  jobs.forEach(respond)
  assert.equal(record().decision, 'pending')
  assert.equal(run('status', root).remaining, 3)
  respond(late)
  const result = record()
  assert.equal(result.decision, 'keep')
  assert.equal(result.phase, 'complete')
  assert.equal(run('status', root).kept, '1')
  const vote = JSON.parse(readFileSync(late.reply, 'utf8'))
  save(late.reply, { ...vote, why: 'Edited explanation with the same vote.' })
  assert.equal(run('status', root).decision, 'pending')
})

test('a panel win cannot approve different evidence', t => {
  const { root, jobs, record } = fixture(t)
  jobs.forEach(respond)
  writeFileSync(join(root, '1', 'label.txt'), 'Discard')
  assert.equal(record().decision, 'pending')
  assert.equal(existsSync(join(root, 'log', '1.json')), false)
})

test('a functional regression overrules unanimous approval', t => {
  const { panel, jobs, record } = fixture(t, false)
  jobs.forEach(respond)
  assert.equal(assessPanel(panel, '1').decision, 'keep')
  const result = record()
  assert.equal(result.decision, 'reject')
  assert.deepEqual(result.failedGuards, ['preservesText'])
  assert.equal(result.kept, '0')
})
