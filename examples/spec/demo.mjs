#!/usr/bin/env node
// A single local observer measures both versions. No human or independent review is simulated.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { atlas } from '../../skills/proofclimb/scripts/atlas.mjs'
import { dispatch } from '../../skills/proofclimb/scripts/dispatch.mjs'
import { lens } from '../../skills/proofclimb/scripts/lens.mjs'
import { mission } from '../../skills/proofclimb/scripts/mission.mjs'
import { digest } from '../../skills/proofclimb/scripts/progress.mjs'
import { spec } from '../../skills/proofclimb/scripts/spec.mjs'

const dir = mkdtempSync(join(tmpdir(), 'proofclimb-spec-'))
const app = join(dir, 'app'), run = join(dir, 'private'), index = join(dir, 'atlas')
const contract = join(dir, 'contract.json')
const step = (action, ...args) => mission(action, app, run, ...args)
const write = (file, source) => writeFileSync(join(app, file), source)
const save = (name, data) => writeFileSync(join(run, name), JSON.stringify(data))
const observe = () => JSON.parse(execFileSync(process.execPath, ['observe.mjs'],
  { cwd: app, encoding: 'utf8', windowsHide: true, timeout: 15000 }))
const gate = checks => ({ author: 'fixture', reviewers: [], checks })
function record(task, values) {
  const [report] = step('brief', task)
  report.result.summary = 'Ran the library fixture in a fresh Node process.'
  for (const check of report.result.observations) check.actual = values[check.id]
  save(task + '.json', report)
  step('finish', task, report.result.summary, task + '.json')
}

try {
  process.env.CODEX_HOME = dir
  mkdirSync(app)
  mkdirSync(run)
  write('member.mjs', [
    'export const move = (row, desk) => desk === "West" ? { ...row, current: desk } : row',
    'export const issued = row => row.issued',
    'export const current = row => row.current'
  ].join('\n'))
  write('receipt.mjs', 'export { issued as print } from "./member.mjs"')
  write('export.mjs', [
    'import { print } from "./receipt.mjs"',
    'export const schedule = (row, day) => ({ row, due: day + 1 })',
    'export const exportDay = (job, day) => day >= job.due ? print(job.row) : null'
  ].join('\n'))
  const worker = (desk, key) => [
    'import { ' + desk + ' } from "./member.mjs"',
    'export function send(row, event, log) {',
    '  const key = ' + key,
    '  if (!log.has(key)) log.set(key, ' + desk + '(row))',
    '  return log.get(key)',
    '}'
  ].join('\n')
  write('worker.mjs', worker('issued', 'row.loan'))
  write('observe.mjs', [
    'import { move } from "./member.mjs"',
    'import { send } from "./worker.mjs"',
    'import { print } from "./receipt.mjs"',
    'import { schedule, exportDay } from "./export.mjs"',
    'const start = { loan: 7, issued: "East", current: "East" }',
    'const moved = move(start, "West"), log = new Map()',
    'const destination = send(moved, 1, log)',
    'send(moved, 1, log)',
    'const once = log.size',
    'send(moved, 2, log)',
    'const unchanged = move(start, "Unknown").current',
    'const issued = print(moved)',
    'const job = schedule(moved, 1)',
    'if (exportDay(job, 1) !== null) throw Error("Export arrived early")',
    'const delayed = exportDay(job, 2)',
    'console.log(JSON.stringify({ destination, issued, delayed, unchanged, once, separate: log.size }))'
  ].join('\n'))

  // Attach an executable discovery check to every reference in the bundled example.
  const source = JSON.parse(readFileSync(new URL('./contract.json', import.meta.url), 'utf8'))
  for (const observation of source.baseline) {
    const rule = source.rules.find(r => r.id === observation.id)
    observation.probe = { task: 'baseline', check: rule.check, layer: rule.layer }
  }
  writeFileSync(contract, JSON.stringify(source))
  const mapped = spec(contract)
  assert.equal(mapped.decision, 'mapped')
  save('tasks.json', { objective: 'Move reminders while retaining issued receipts.',
    inputs: ['member.mjs','receipt.mjs','export.mjs','observe.mjs'], tasks: [
      { id: 'baseline', kind: 'discover', accept: 'Observe the original worker and readers.',
        gate: gate(mapped.probes.map(p => p.check)) },
      { id: 'deliver', kind: 'implement', after: ['baseline'], writes: ['worker.mjs'],
        accept: 'Resolve current membership and send once per loan and event.' },
      { id: 'handoff', kind: 'verify', after: ['deliver'], accept: 'Replay the controls and the intended changes.',
        gate: gate([...mapped.mapping.map(m => m.check), mapped.pin]) }
    ] })
  const draft = step('init')
  assert.equal(dispatch(app, run).decision, 'hold')
  step('approve', draft.planHash, 'Disposable synthetic example only')
  const { waves } = dispatch(app, run)
  const before = observe()
  record('baseline', before)
  write('worker.mjs', worker('current', 'JSON.stringify([row.loan, event])'))
  const after = observe()
  save('delta.json', { before, after })
  step('finish', 'deliver', 'Measured both worker versions on the same fixture.', 'delta.json')
  record('handoff', { ...observe(), contract: digest(JSON.parse(readFileSync(contract, 'utf8'))) })
  const verified = spec(contract, app, run)
  assert.equal(verified.decision, 'matched')
  assert.equal(verified.referencedOnly.length, 0)
  atlas('build', app, index)
  const readers = lens(app, index, 'receipt.mjs').paths.map(p => p.file).sort()

  // Simulate a later regression. Stale evidence must stop acceptance before a new run.
  write('receipt.mjs', 'export { current as print } from "./member.mjs"')
  const stale = spec(contract, app, run)
  assert.equal(stale.decision, 'review')
  const broken = observe()
  assert.notEqual(broken.issued, after.issued)
  console.log(JSON.stringify({ scope: 'Synthetic Node fixture, one observer, in-memory events and deferred export',
    waves, readers, before, after, changed: verified.delta.changed, retained: verified.delta.retained,
    probes: verified.probes.length, decision: verified.decision,
    regression: { decision: stale.decision, changed: dispatch(app, run).resume.changed,
      issued: broken.issued, delayed: broken.delayed } }, null, 2))
} finally {
  rmSync(dir, { recursive: true, force: true })
}
