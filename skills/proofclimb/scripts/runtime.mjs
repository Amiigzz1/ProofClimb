#!/usr/bin/env node
// Opt-in hooks for local fixtures. The CLI only compares two existing JSON documents.
import { lstatSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const kinds = new Set(['read', 'write', 'query', 'queue', 'cache', 'notify', 'event'])
const statuses = new Set(['ok', 'pending', 'failed', 'attempt'])
const limit = 10000
const revision = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const safe = s => typeof s === 'string' && !/secret|password|passwd|credential|token|api_?key|private_?key|bearer|\.env/i.test(s)
function need(condition, message) {
  if (!condition) throw new Error(message)
}

function check(event) {
  const { source, kind, target, status = 'ok', changed } = event
  need(safe(source) && source.length <= 512 && source.split('/').every(p => p && !p.startsWith('.') &&
    !/[\\:*?"<>\x00-\x1f|]/.test(p)), 'Use a project-relative source without private data')
  need(kinds.has(kind) && statuses.has(status) && safe(target) && /^[a-z_]\w{0,79}(?:\.[a-z_]\w{0,79})?$/i.test(target),
    'Use an operation category and an identifier without values')
  need(changed === undefined || kind === 'write' && typeof changed === 'boolean', 'Invalid state observation')
  need(Object.keys(event).every(k => ['source','kind','target','status','changed'].includes(k)), 'Unexpected event fields')
  return { source, kind, target, status, ...(changed !== undefined ? { changed } : {}) }
}

export function recorder(rev) {
  need(revision(rev), 'Use the graph revision')
  const events = []
  function add(event) {
    need(events.length < limit, 'Event limit reached. Split this fixture.')
    const row = check(event)
    events.push(row)
    return row
  }
  return {
    observe(source, kind, target) { add({ source, kind, target }) },
    wrap(source, kind, target, fn, snapshot) {
      check({ source, kind, target })
      need(typeof fn === 'function' && (snapshot === undefined || kind === 'write' && typeof snapshot === 'function'),
        'Supply a function and optionally a synchronous write snapshot')
      return function (...args) {
        const before = snapshot && structuredClone(snapshot())
        const row = add({ source, kind, target, status: 'pending' })
        function fail(error) {
          row.status = 'failed'
          throw error
        }
        function finish(result) {
          if (snapshot) row.changed = !isDeepStrictEqual(before, snapshot())
          row.status = 'ok'
          return result
        }
        try {
          const result = Reflect.apply(fn, this, args)
          return typeof result?.then === 'function' ? Promise.resolve(result).then(finish).catch(fail) : finish(result)
        } catch (error) { return fail(error) }
      }
    },
    packet() { return { revision: rev, events: events.map(row => ({ ...row })) } }
  }
}

const signature = (source, kind, target) => JSON.stringify([source, kind, target])
export function runtime(graph, packet) {
  need(revision(graph?.revision) && Array.isArray(graph.edges) && Array.isArray(graph.nodes), 'Expected a graph')
  need(graph.revision === packet?.revision, 'Graph and observation revisions differ')
  need(Array.isArray(packet.events) && packet.events.length <= limit, 'Expected a bounded events array')
  const files = new Set(graph.nodes.filter(n => n.kind === 'file').map(n => n.id))
  const effects = new Map(graph.nodes.filter(n => ['field','table','effect'].includes(n.kind)).map(n => [n.id, n.label]))
  const expected = new Map()
  for (const { from, to, kind, line } of graph.edges) {
    if (!files.has(from) || !effects.has(to) || !kinds.has(kind)) continue
    const id = signature(from.slice(5), kind, effects.get(to))
    if (!expected.has(id)) expected.set(id, [])
    if (Number.isSafeInteger(line)) expected.get(id).push(line)
  }
  const observed = [], unexpected = [], unresolved = [], matched = new Set()
  for (const event of packet.events) {
    const row = check(event)
    const id = signature(row.source, row.kind, row.target)
    const lines = expected.get(id)
    const item = { sequence: observed.length + 1, ...row, lines: lines ?? [] }
    observed.push(item)
    if (!lines) unexpected.push(item)
    else matched.add(id)
    if (row.status === 'failed' || row.status === 'pending') unresolved.push(item.sequence)
  }
  const warnings = []
  if (!observed.length) warnings.push('No observations supplied.')
  if (unresolved.length) warnings.push('Some calls failed or remain in flight.')
  if (unexpected.length) warnings.push('Investigate each unexpected operation and repeat the fixture.')
  if (graph.incomplete) warnings.push('Review partial graph warnings separately.')
  if (observed.some(e => e.status === 'attempt')) warnings.push('Attempted statements require independent outcome checks.')
  return {
    revision: graph.revision, decision: !observed.length || unexpected.length || unresolved.length ? 'pending' : 'covered',
    observed, unexpected, unresolved, matched: matched.size, unobserved: expected.size - matched.size, warnings,
    note: 'Covered means the recorded operations have candidate edges. Verify actual results, missing paths and side effects separately.'
  }
}

function load(file) {
  const s = lstatSync(file)
  need(s.isFile() && s.size <= 16 * 1024 * 1024, 'Use regular JSON files up to 16 MiB')
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    need(process.argv.length === 4, 'Usage: node runtime.mjs GRAPH_JSON EVENTS_JSON')
    const result = runtime(load(process.argv[2]), load(process.argv[3]))
    console.log(JSON.stringify(result, null, 2))
    if (result.decision === 'pending') process.exitCode = 2
  } catch {
    console.log(JSON.stringify({ decision: 'pending', reason: 'Check graph, matching revision and sanitized event packet.' }))
    process.exitCode = 2
  }
}
