import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { outline } from '../skills/proofclimb/scripts/outline.mjs'
import { ordered } from '../skills/proofclimb/scripts/plan.mjs'
import { buildRoadmap } from '../skills/proofclimb/scripts/roadmap.mjs'

const project = fileURLToPath(new URL('../examples/permissions/', import.meta.url))
const objective = 'Preserve the audience of a shared page after its author moves'
const inspect = { id: 'inspect', kind: 'discover', accept: 'Record the original audience.' }

test('a real outline gains a join across the outcome and test suite, preserving the open scope decision', () => {
  const { draft } = outline(project, 'site.mjs', ['owner'])
  const before = structuredClone(draft)
  const map = buildRoadmap(draft, { objective })
  assert.deepEqual(draft, before)
  assert.equal(map.objective, objective)
  assert.deepEqual(map.phases.map(p => p.id), ['discover', 'implement', 'verify', 'handoff'])
  const byId = new Map(map.tasks.map(t => [t.id, t]))
  for (const task of before.tasks) {
    const expanded = byId.get(task.id)
    for (const [key, value] of Object.entries(task)) assert.deepEqual(expanded[key], value)
    assert.equal(expanded.phase, task.kind)
    assert.ok(Number.isSafeInteger(expanded.priority))
    assert.ok(expanded.action && expanded.check && expanded.rollback && expanded.risks.length)
    assert.equal(expanded.evidence, undefined)
    assert.equal(expanded.trace, undefined)
  }
  assert.ok(byId.get('change').action.includes('site.mjs'))
  assert.ok(byId.get('change').decisions.length)
  const final = ordered(map).at(-1)
  assert.equal(final.kind, 'verify')
  assert.equal(final.phase, 'handoff')
  const checks = draft.tasks.filter(t => t.kind === 'verify')
  assert.ok(checks.length >= 2)
  assert.deepEqual(final.after, checks.map(t => t.id))
  assert.deepEqual(buildRoadmap(map), map)
})

test('custom phases, evidence and dependency order survive a second session', () => {
  const draft = {
    objective, inputs: ['api.js'], phases: [{ id: 'policy', title: 'Review business rules' }],
    tasks: [
      { id: 'read', kind: 'verify', after: ['publish'], accept: 'Reopen the shared page.' },
      { ...inspect, phase: 'policy', evidence: ['readback.txt'], priority: 7,
        action: 'Read an unmodified page.', check: 'Compare recipient IDs.',
        rollback: 'Retire the fixture.', risks: ['The cached audience may be stale.'] },
      { id: 'publish', kind: 'implement', writes: ['api.js'], after: ['inspect'],
        accept: 'Keep the page available to prior readers.' },
      { id: 'signoff', kind: 'verify', phase: 'handoff', after: ['read'], accept: 'Summarize the evidence.' }
    ]
  }
  const map = buildRoadmap(draft)
  assert.deepEqual(map.phases[0], draft.phases[0])
  assert.deepEqual(map.inputs, draft.inputs)
  assert.deepEqual(map.tasks[1], draft.tasks[1])
  assert.deepEqual(ordered(map).map(t => t.id), ['inspect', 'publish', 'read', 'signoff'])
  assert.deepEqual(buildRoadmap(JSON.parse(JSON.stringify(map))), map)
})

test('priority favors the longest remaining chain among independent tasks regardless of declaration order', () => {
  const tasks = [
    { ...inspect, id: 'other' },
    { ...inspect, id: 'replay', after: ['inspect'] },
    inspect
  ]
  const map = buildRoadmap({ objective, tasks })
  const [other, , first, last] = map.tasks
  assert.ok(first.priority < other.priority)
  assert.deepEqual(last.after, ['other', 'replay'])
  assert.ok(map.tasks.every(t => t.kind !== 'implement'))
})

test('Arabic generated guidance retains user wording and handles a handoff ID already used elsewhere', () => {
  const draft = { objective: 'تأكيد نتيجة القراءة', tasks: [{ ...inspect, id: 'handoff', accept: 'تسجيل النتيجة الحالية' }] }
  const map = buildRoadmap(draft, { language: 'ar' })
  assert.equal(map.tasks[0].accept, draft.tasks[0].accept)
  assert.deepEqual(map.tasks[1].after, ['handoff'])
  assert.notEqual(map.tasks[1].id, 'handoff')
  const labels = [...map.phases.map(p => p.title), ...map.tasks.flatMap(t => [t.action, t.check, t.rollback, ...t.risks])]
  assert.ok(labels.every(text => /\p{Script=Arabic}/u.test(text)))
  assert.deepEqual(buildRoadmap(map, { language: 'ar' }), map)
})

test('a branch-specific signoff cannot bypass an independent outstanding check', () => {
  const partial = { id: 'handoff', kind: 'verify', after: ['inspect'], accept: 'Confirm the audience.' }
  const map = buildRoadmap({ objective, tasks: [inspect, partial, { ...inspect, id: 'offline' }] })
  assert.equal(map.tasks.length, 4)
  assert.deepEqual(map.tasks.at(-1).after, ['handoff', 'offline'])
  assert.deepEqual(buildRoadmap(map), map)
})

test('rejects missing objectives and invalid declarations before adding a terminal task', () => {
  assert.throws(() => buildRoadmap({ tasks: [inspect] }), /objective/i)
  for (const tasks of [[], [inspect, inspect], [{ ...inspect, after: ['handoff'] }], [{ ...inspect, phase: 'typo' }],
    [{ ...inspect, after: ['inspect'] }], [{ ...inspect, kind: 'remove' }],
    [{ ...inspect, priority: 1.5 }], [{ ...inspect, action: '' }]]) {
    assert.throws(() => buildRoadmap({ objective, tasks }))
  }
})
