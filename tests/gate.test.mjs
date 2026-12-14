import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../skills/proofclimb/scripts/hc.mjs', import.meta.url))
const save = (path, value) => writeFileSync(path, JSON.stringify(value))
function hc(status, ...args) {
  const child = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', windowsHide: true })
  assert.equal(child.status, status, child.stdout + child.stderr)
  return JSON.parse(child.stdout)
}

test('a pinned suite blocks stale evidence, rejects a green check with the wrong items and verifies the kept round', t => {
  const dir = mkdtempSync(join(tmpdir(), 'hc lab gate '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, 'app'), run = join(dir, 'private')
  const adapter = join(dir, 'trusted.mjs'), source = join(root, 'cart.json')
  mkdirSync(root)
  save(source, [])
  writeFileSync(adapter, `
    import { readFileSync } from 'node:fs'
    const original = () => () => ({ items: [] })
    const candidate = () => () => ({ items: JSON.parse(readFileSync(new URL('./app/cart.json', import.meta.url))) })
    export default {
      actions: ['load'], seed: 17, runs: 0, baseline: original, candidate,
      expected: [{ path: ['load'], field: 'items', from: [], to: [1] }],
      mutants: { empty: original }
    }
  `)
  const initial = hc(0, 'start', root, run, 'cart.json')
  const assess = code => hc(code, 'assess', root, run, adapter)
  const preview = assess(1)
  assert.equal(preview.revision, initial.revision)
  const { seed, corpusHash } = preview.lab
  save(join(run, 'plan.json'), {
    objective: 'Restore the selected item', goals: ['nonempty'], guards: [], budget: 2,
    proof: { nonempty: 'state' }, lab: { seed, corpusHash, adapterHash: preview.adapterHash, mutants: ['empty'] }
  })

  function packet(items) {
    save(source, items)
    const { id, base, revision, trace } = hc(0, 'packet', root, run)
    save(join(run, id, 'items.json'), items)
    save(join(run, trace), { revision, observations: [
      { check: 'nonempty', layer: 'state', result: items.length > 0, file: 'items.json' }
    ] })
    return { record: code => hc(code, 'run', 'record', run, id, base, revision),
      attach: evidence => save(join(run, id, 'lab.json'), evidence) }
  }
  const baseline = packet([]).record(0)
  assert.equal(baseline.decision, 'baseline')
  assert.equal(baseline.lab, undefined)

  const first = packet([1, 2])
  assert.match(first.record(2).reason, /lab.json/)
  first.attach(preview)
  assert.match(first.record(2).reason, /revision/)
  assert.deepEqual(readdirSync(join(run, 'log')), ['0.json'])
  first.attach(assess(1))
  const rejected = first.record(1)
  assert.equal(rejected.decision, 'reject')
  assert.deepEqual(rejected.failedGoals, [])
  assert.equal(rejected.lab.failureCount, 1)
  assert.equal(rejected.kept, '0')

  const second = packet([1])
  const full = assess(0)
  second.attach(full)
  const kept = second.record(0)
  assert.equal(kept.decision, 'keep')
  assert.equal(kept.phase, 'complete')
  assert.equal(kept.lab.killed, 1)
  writeFileSync(adapter, "throw new Error('history must read saved evidence only')")
  assert.deepEqual(hc(0, 'history', run).rounds.map(r => r.decision), ['baseline', 'reject', 'keep'])
  second.attach({ ...full, adapterHash: '0'.repeat(64) })
  assert.equal(hc(2, 'run', 'status', run).decision, 'pending')
  second.attach(full)
  assert.equal(hc(0, 'run', 'status', run).keptRevision, full.revision)
})
