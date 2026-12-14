#!/usr/bin/env node
// A read-only join of project dependencies, approved scope, measured results and reviewed lessons.
import { pathToFileURL } from 'node:url'
import { atlas } from './atlas.mjs'
import { locations, readIndex } from './atlas-scan.mjs'
import { audit } from './contract.mjs'
import { inspect } from './mission.mjs'
import { need } from './progress.mjs'
import { journal } from './journal.mjs'

export function review(root, run, store, memory, context) {
  need(root && run && store && Boolean(memory) === Boolean(context), 'Usage: review ROOT RUN ATLAS [JOURNAL CONTEXT]')
  const status = atlas('status', root, store)
  const board = inspect(root,run)
  const evidence = audit(board)
  const reasons = new Set()
  const gaps = []
  if (status.stale) reasons.add('Rebuild the stale atlas before using its relationships')
  if (status.incomplete) reasons.add('Review omissions and warnings in the index')
  if (board.status !== 'complete') reasons.add('Mission status is ' + board.status)
  if (evidence.questions.length) reasons.add('Resolve the listed product decisions')
  if (evidence.attachments.length) reasons.add('Inspect tasks with file attachments only')
  if (evidence.historical.length) reasons.add('Separate historical checks from current observations')
  const tracked = new Set(evidence.tracked)
  const edits = [...new Set(board.tasks.flatMap(t => t.writes))]
  const tests = new Set()
  if (!status.stale) {
    const loc = locations(root,store,false)
    const snapshot = readIndex(loc.store,loc.identity,true)
    need(snapshot.revision === status.revision, 'Index changed during review')
    const files = new Map(snapshot.files.map(row => [row.file,row]))
    const reverse = new Map()
    for (const row of snapshot.files) for (const ref of row.refs) {
      if (!ref.to || ref.to === row.file) continue
      if (!reverse.has(ref.to)) reverse.set(ref.to, new Map())
      if (!reverse.get(ref.to).has(row.file)) reverse.get(ref.to).set(row.file, ref)
    }
    // Traverse all changed roots together. Deduplicate indirect callers shared by several files.
    const pending = edits.slice(), reached = new Set(edits)
    for (const path of edits) {
      const entry = files.get(path)
      if (!entry) gaps.push({ file:path, reason:'New or unindexed write' })
      else if (entry.parser === 'path-only') gaps.push({ file:path, reason:'No symbol analysis' })
    }
    for (const file of pending) {
      for (const [reader,ref] of reverse.get(file) ?? []) {
        if (reached.has(reader)) continue
        reached.add(reader)
        pending.push(reader)
        if (/(?:^|\/)(?:tests?|specs?)\/|[._-](?:spec|test)\./i.test(reader)) tests.add(reader)
        if (!tracked.has(reader)) gaps.push({ file:reader, via:file, line:ref.line, reason:'Untracked candidate consumer' })
      }
    }
    // A tracked check can depend on a different reader with no import of the changed owner.
    const omitted = new Set(gaps.map(g => g.file))
    for (const path of tracked) {
      for (const ref of files.get(path)?.refs ?? []) {
        if (!ref.to || tracked.has(ref.to) || omitted.has(ref.to)) continue
        omitted.add(ref.to)
        gaps.push({file:ref.to, via:path, line:ref.line, reason:'Untracked dependency of a selected file'})
      }
    }
    if (gaps.length) reasons.add('Check readers and files outside the declared coverage')
  }
  const final = board.tasks.at(-1)
  if (!final.gate?.checks.some(c => ['execution','state','ui'].includes(c.layer)))
    reasons.add('The final task has no required application observation')
  if (!final.gate?.reviewers.length) reasons.add('No separate reviewer required for the final task')
  const history = memory && journal('recall', root, memory, context)
  if (history?.stale.length) reasons.add('Revalidate stale project lessons')
  return { decision:reasons.size ? 'review' : 'declared-checks-matched', reasons:[...reasons], evidence,
    graph: { revision:status.revision, stale:status.stale, coverage:status.coverage, counts:status.counts,
      warnings:status.warnings, skipped:status.skipped, limitations:status.limitations },
    edits, gaps, testsToInspect:[...tests], history,
    reminder:'Use links for disconnected readers. Check external configuration, dynamic routes, jobs, legacy records and product decisions with their owners.' }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2)
    need([3,5].includes(args.length), 'Usage: review ROOT RUN ATLAS [JOURNAL CONTEXT]')
    const result = review(...args)
    console.log(JSON.stringify(result, null, 2))
    if (result.decision === 'review') process.exitCode = 2
  } catch (e) {
    console.log(JSON.stringify({ decision:'pending', reason:e.message }))
    process.exitCode = 2
  }
}
