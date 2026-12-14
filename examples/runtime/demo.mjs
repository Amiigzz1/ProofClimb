#!/usr/bin/env node
// No live infrastructure. The worker is an independent consumer in this local fixture.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { graph } from '../../skills/proofclimb/scripts/graph.mjs'
import { recorder, runtime } from '../../skills/proofclimb/scripts/runtime.mjs'
import { transfer } from './service.mjs'

const file = 'service.mjs'
const mapped = graph(fileURLToPath(new URL('./', import.meta.url)), file)
const capture = recorder(mapped.revision)
const item = { active: true, desk_id: 'west' }
const localCache = new Set([item]), waiting = [], delivered = []
const cache = { evict: capture.wrap(file, 'cache', 'cache.evict', row => localCache.delete(row)) }
const queue = { enqueue: capture.wrap(file, 'queue', 'queue.enqueue', row => waiting.push(row)) }
const move = capture.wrap(file, 'write', 'record.desk_id', transfer, () => item.desk_id)

assert.equal(move(item, 'east', cache, queue), true)
assert.equal(item.desk_id, 'east')
assert.equal(waiting.length, 1)
assert.equal(localCache.size, 0)
const initial = runtime(mapped, capture.packet())
assert.equal(initial.decision, 'covered')
console.log('Transfer   Recorded a state change, a cache eviction and one queued job.')

// The worker was absent from the static plan. Draining the queue reveals a new effect.
const send = capture.wrap('demo.mjs', 'notify', 'reminder.send', row => delivered.push(row.desk_id))
while (waiting.length) send(waiting.shift())
assert.deepEqual(delivered, ['east'])
const final = runtime(mapped, capture.packet())
assert.equal(final.decision, 'pending')
assert.deepEqual(final.unexpected.map(e => e.target), ['reminder.send'])
console.log('Worker     Pending. Investigate reminder.send and add a delivery check before accepting the change.')
