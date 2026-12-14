#!/usr/bin/env node
// Local, read-only lookup. The journal owns freshness, review and failure deduplication.
import { pathToFileURL } from 'node:url'
import { journal } from './journal.mjs'
import { pathParts } from './plan.mjs'
import { need } from './progress.mjs'

const usage = 'recall ROOT STORE CONTEXT QUERY [--file PATH] [--bytes 512..1048576] [--limit 1..100]'
const common = new Set('a an and are at by for from in is of on or the to with في من و أو الى إلى على عن'.split(' '))
const weights = { topic: 5, summary: 3, practice: 1 }

function words(text) {
  const normalized = text.normalize('NFKC').replace(/[\u0640\u064b-\u065f\u0670]/gu, '')
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').toLowerCase()
  return (normalized.match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) ?? []).filter(t => !common.has(t))
}

function options(args) {
  const flags = new Set()
  const opts = { bytes: 8192, limit: 5 }
  while (args.length) {
    const flag = args.shift(), value = args.shift()
    need(['--file','--bytes','--limit'].includes(flag) && !flags.has(flag) && value, usage)
    flags.add(flag)
    if (flag === '--file') {
      pathParts(value)
      opts.file = value
    } else {
      need(/^[1-9]\d*$/.test(value), usage)
      const n = Number(value)
      need(flag === '--bytes' ? n >= 512 && n <= 1048576 : n <= 100, usage)
      opts[flag.slice(2)] = n
    }
  }
  return opts
}

function rank(row, terms, file) {
  const hits = {}
  const available = new Set(terms)
  let score = 0
  for (const [field, weight] of Object.entries(weights)) {
    const fieldTerms = new Set(words(row[field]))
    const matches = [...available].filter(term => fieldTerms.has(term))
    if (matches.length) hits[field] = matches
    for (const term of matches) available.delete(term)
    score += weight * matches.length
  }
  if (!score) return null
  // File and time cannot turn an unrelated entry into a candidate.
  const sameFile = Boolean(file && row.sources.includes(file))
  return { row, hits, sameFile, coverage: terms.size - available.size, score: score + (sameFile ? 4 : 0) }
}

const encode = result => JSON.stringify(result) + '\n'
// The byte count includes the count itself, UTF-8 encoding, JSON escapes and the final LF.
function measure(report, payloadBytes) {
  // The header includes both brackets. Account for serialized rows and their commas separately.
  const length = () => Buffer.byteLength(encode({ ...report, results: [] })) + payloadBytes
  report.bytes = 0
  let next = length()
  while (report.bytes !== next) {
    report.bytes = next
    next = length()
  }
  return report.bytes
}

export function recall(root, store, context, query, ...args) {
  need(root && store && context && typeof query === 'string' && query.length <= 512 && !query.startsWith('--'), usage)
  const terms = new Set(words(query))
  need(terms.size && terms.size <= 32, 'Use 1 to 32 distinct topical terms')
  const { bytes, limit, file } = options(args)
  const data = journal('recall', root, store, context)
  const mismatch = data.stale.filter(entry => entry.reasons.includes('Context changed')).length
  const excluded = { context: mismatch, stale: data.stale.length - mismatch, proposed: data.proposed.length,
    archived: data.archived.length, historical: 0, unrelated: 0 }
  const candidates = []
  for (const row of data.fresh) {
    need(row.review?.decision === 'accept', 'Unexpected unreviewed journal row')
    if (row.historical) {
      excluded.historical++
      continue
    }
    const result = rank(row, terms, file)
    if (result) candidates.push(result)
    else excluded.unrelated++
  }
  candidates.sort((a,b) => b.coverage - a.coverage || b.score - a.score ||
    b.row.review.at.localeCompare(a.row.review.at) || a.row.id.localeCompare(b.row.id, 'en'))

  // Count only topical members of failure groups already deduplicated by proof in the journal.
  const relevant = new Set(candidates.map(item => item.row.id))
  const repeated = new Map()
  for (const group of data.recurring) {
    const ids = group.failures.filter(id => relevant.has(id))
    if (ids.length > 1) for (const id of ids) repeated.set(id, ids.length)
  }
  const report = { advisory: true, terms: terms.size, excluded, matched: candidates.length,
    repeatedFailures: repeated.size, budget: bytes, limit, omitted: candidates.length,
    budgetHit: false, results: [], bytes: 0 }
  let payloadBytes = 0
  need(measure(report, payloadBytes) <= bytes, 'Increase the byte budget to fit the response header')
  for (const { row, coverage, score, hits, sameFile } of candidates) {
    if (report.results.length >= limit) break
    const { id, topic, kind, summary, practice, sources, evidence, note, task, revision, expires } = row
    const entry = { id, kind, topic, summary, practice, sources, evidence, note, task, revision, expires,
      reviewed: row.review.at, coverage, score, hits, sameFile, distinctFailures: repeated.get(id) }
    const size = Buffer.byteLength(JSON.stringify(entry)) + (report.results.length ? 1 : 0)
    report.omitted--
    if (measure(report, payloadBytes + size) > bytes) {
      report.omitted++
      report.budgetHit = true
    } else {
      report.results.push(entry)
      payloadBytes += size
    }
  }
  need(measure(report, payloadBytes) <= bytes, 'Increase the byte budget')
  return report
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.stdout.write(encode(recall(...process.argv.slice(2))))
  } catch (error) {
    const out = encode({ decision: 'pending', reason: error.message })
    process.stdout.write(Buffer.byteLength(out) <= 512 ? out : encode({ decision: 'pending', reason: usage }))
    process.exitCode = 2
  }
}
