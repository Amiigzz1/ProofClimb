#!/usr/bin/env node
// The editor, its data and the run directory exist only for this example.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../../skills/proofclimb/scripts/hc.mjs', import.meta.url))
const temp = mkdtempSync(join(tmpdir(), 'proofclimb-investigation-'))
const site = join(temp, 'site')
const run = join(temp, 'run')
const json = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + '\n')
function invoke(code, ...args) {
  const child = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })
  if (child.error) throw child.error
  assert.equal(child.status, code, child.stderr || child.stdout)
  return JSON.parse(child.stdout)
}
const hc = (...args) => invoke(0, ...args)

// Pin prerequisites before work starts and keep them when adding the result.
const taskFile = join(run, 'tasks.json')
function pinTask(id) {
  const plan = hc('plan', run, '--pin')
  const task = plan.tasks.find(t => t.id === id)
  assert.ok(task.basis)
  json(taskFile, plan)
  return evidence => {
    Object.assign(task, evidence)
    json(taskFile, plan)
  }
}

// Start each trial with identical data. A separate process runs the synthetic editor.
function observe(id, revision) {
  const entry = hc('packet', site, run)
  assert.equal(entry.id, id)
  assert.equal(entry.revision, revision)
  const packet = join(run, entry.id)
  const ledger = join(run, entry.trace)
  const file = join(temp, 'drafts.json')
  const before = { current: 'Original', other: 'Another draft' }
  const requested = 'Revised'
  json(file, before)
  const banner = execFileSync(process.execPath, [join(site, 'editor.mjs'), file, requested],
    { encoding: 'utf8' }).trim()
  assert.equal(banner, 'Saved')
  writeFileSync(join(packet, 'banner.txt'), banner)
  const observations = [{ check: 'persists', layer: 'ui', result: banner === 'Saved', file: 'banner.txt' }]
  if (id === '0') {
    json(ledger, { revision, observations })
    const partial = invoke(2, 'trace', run, id, revision)
    assert.equal(partial.checks.persists, null)
    console.log('Trace      The editor says "' + banner + '". Persistence stays pending until we reopen the file.')
  }

  const after = JSON.parse(readFileSync(file, 'utf8'))
  json(join(packet, 'reload.json'), { before, requested, after })
  observations.push(
    { check: 'persists', layer: 'state', result: after.current === requested, file: 'reload.json' },
    { check: 'otherIntact', layer: 'state', result: after.other === before.other, file: 'reload.json' }
  )
  json(ledger, { revision, observations })
  return after.current
}

try {
  mkdirSync(site)
  const store = `import { readFileSync, writeFileSync } from 'node:fs'
export function saveDraft(file, title) {
  const drafts = JSON.parse(readFileSync(file, 'utf8'))
  const updated = { ...drafts, current: title }
  writeFileSync(file, JSON.stringify(drafts))
}
`
  writeFileSync(join(site, 'store.mjs'), store)
  writeFileSync(join(site, 'editor.mjs'), `import { saveDraft } from './store.mjs'
saveDraft(process.argv[2], process.argv[3])
console.log('Saved')
`)
  const start = hc('start', site, run, 'editor.mjs', 'store.mjs')
  const found = hc('find', site, 'saveDraft')
  const owner = found.matches.find(m => m.kind === 'definition')
  assert.equal(owner.file, 'store.mjs')
  const impact = hc('impact', site, owner.file)
  assert.equal(impact.dependents[0].file, 'editor.mjs')
  json(join(run, 'imports.json'), { found, impact })
  console.log('Find       editor.mjs imports saveDraft from ' + owner.file + ' (line ' + owner.line + ').')

  json(join(run, 'plan.json'), { objective: 'Persist the edited title and preserve the other draft',
    budget: 2, goals: ['persists'], guards: ['otherIntact'], proof: { persists: 'state', otherIntact: 'state' } })
  const discover = { id: 'reproduce', kind: 'discover', accept: 'Reopen the file and confirm the lost edit',
    evidence: ['imports.json'], trace: { id: '0', revision: start.revision, expect: { persists: false, otherIntact: true } } }
  const implement = { id: 'save', kind: 'implement', after: ['reproduce'], writes: [owner.file],
    accept: 'Change only the storage function to write the updated drafts' }
  const verify = { id: 'reload', kind: 'verify', after: ['save'],
    accept: 'Reopen the edited draft and check the other title is untouched' }
  json(taskFile, { tasks: [discover, implement, verify] })

  const original = observe('0', start.revision)
  const baseline = hc('run', 'record', run, '0', '-', start.revision)
  assert.equal(baseline.decision, 'baseline')
  assert.deepEqual(baseline.failedGoals, ['persists'])
  assert.deepEqual(baseline.failedGuards, [])
  console.log('Baseline   Requested "Revised", reopened "' + original + '". The other draft is intact.')

  assert.deepEqual(hc('plan', run).ready, ['save'])
  const finishEdit = pinTask(implement.id)
  const ready = hc('ready', site, run, implement.id)
  assert.equal(ready.decision, 'ready')
  assert.deepEqual(ready.writes, ['store.mjs'])
  writeFileSync(join(site, owner.file), store.replace('JSON.stringify(drafts)', 'JSON.stringify(updated)'))
  const diff = hc('diff', site, run)
  assert.deepEqual(diff.changes, [{ file: owner.file, change: 'modified' }])
  json(join(run, 'diff.json'), diff)
  console.log('Change     Only store.mjs changed. It now writes the updated drafts.')

  finishEdit({ evidence: ['diff.json'] })
  assert.deepEqual(hc('plan', run).ready, ['reload'])
  const finishVerification = pinTask(verify.id)
  const revised = observe('1', diff.revision)
  assert.equal(hc('run', 'record', run, '1', '0', diff.revision).decision, 'keep')
  finishVerification({ trace: { id: '1', revision: diff.revision, expect: { persists: true, otherIntact: true } } })
  assert.equal(hc('plan', run).complete, true)
  const status = hc('run', 'status', run)
  assert.equal(status.phase, 'complete')
  assert.equal(status.kept, '1')
  assert.equal(status.keptRevision, diff.revision)
  console.log('Round 1    Reopened "' + revised + '". The other draft is intact. All three tasks are complete.')
  const report = hc('report', site, run)
  assert.equal(report.decision, 'complete')
  const results = Object.fromEntries(report.claims.map(c => [c.check, [c.before, c.after]]))
  assert.deepEqual(results, { persists: [false, true], otherIntact: [true, true] })
  const change = pair => pair.map(value => value ? 'pass' : 'fail').join(' → ')
  console.log('Report     Kept round ' + report.kept + ' | Persistence ' + change(results.persists) +
    ' | Other draft ' + change(results.otherIntact))
} finally {
  rmSync(temp, { recursive: true, force: true })
}
