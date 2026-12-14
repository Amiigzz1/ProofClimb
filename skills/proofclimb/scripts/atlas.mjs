#!/usr/bin/env node
// A checkout-local, immutable-at-read-time graph of candidate relationships.
import { posix } from 'node:path'
import { pathToFileURL } from 'node:url'
import { localModules, tests } from './research.mjs'
import { analyze, compiler, isPython, isScript, pythonBatch } from './atlas-parse.mjs'
import { buildLocked, defaults, locations, need, readIndex, scanAtlas } from './atlas-scan.mjs'

const usage = [
  'atlas build ROOT STORE [--typescript ABSOLUTE_COMPILER] [--max-files N] [--max-entries N]',
  '            [--max-depth N] [--max-bytes N] [--max-file-bytes N] [--max-records N]',
  'atlas status ROOT STORE',
  'atlas show ROOT STORE FILE [--limit N]',
  'atlas impact ROOT STORE FILE [--depth N] [--limit N]',
  'atlas find ROOT STORE TERM [--limit N]'
].join('\n')

const maxima = {
  maxFiles: 250000, maxEntries: 1000000, maxDepth: 256, maxBytes: 8 * 1024 ** 3,
  maxFileBytes: 16 * 1024 ** 2, maxRecords: 1000000, depth: 64, limit: 10000
}
function validate(mode, value, options) {
  need(['build', 'status', 'show', 'find', 'impact'].includes(mode), usage)
  const query = !['build', 'status'].includes(mode)
  need(query ? typeof value === 'string' && value.trim() && !/[\x00-\x1f]/.test(value) : value === undefined, usage)
  for (const [name, v] of Object.entries(options)) {
    if (mode === 'build' && name === 'typescript') {
      need(typeof v === 'string' && v, usage)
      continue
    }
    const allowed = mode === 'build' ? Object.hasOwn(defaults, name) :
      (query && name === 'limit') || (mode === 'impact' && name === 'depth')
    need(allowed && Number.isSafeInteger(v) && v > 0 && v <= maxima[name], usage)
  }
}

function scan(root, previous, limits, build, ts) {
  const old = new Map(previous?.files.map(t => [t.file, t]))
  const files = [], changed = [], added = []
  let parsed = 0, reused = 0, remaining = limits.maxRecords
  let queue = [], bytes = 0
  function flush() {
    if (!queue.length) return
    const tasks = queue.filter(item => isPython(item.row.file))
    const perFile = Math.min(10000, remaining)
    const py = tasks.length && perFile ? pythonBatch(tasks.map(({ source }) => ({ source, budget: perFile }))) : null
    let cursor = 0
    for (const { row, source } of queue) {
      const budget = Math.min(10000, remaining)
      const tree = isPython(row.file) ? py?.[cursor++] : null
      const result = budget ? analyze(row.file, source, budget, ts, tree) :
        { parser: 'path-only', symbols: [], refs: [], truncated: true }
      // A Python batch may have been parsed before earlier rows consumed this budget.
      if (result.symbols.length + result.refs.length > budget) {
        result.truncated = true
        result.symbols.length = Math.min(result.symbols.length, budget)
        result.refs.length = budget - result.symbols.length
      }
      Object.assign(row, result)
      remaining -= result.symbols.length + result.refs.length
      parsed++
    }
    queue = []
    bytes = 0
  }
  const scope = scanAtlas(root, limits, (row, source) => {
    const prior = old.get(row.file)
    old.delete(row.file)
    if (!prior) added.push(row.file)
    else if (prior.hash !== row.hash) changed.push(row.file)
    if (!build) return
    const compatible = prior?.hash === row.hash && !prior.truncated && !prior.fallback &&
      (!isScript(row.file) || prior.version === ts?.version)
    if (compatible) {
      flush()
      const count = prior.symbols.length + prior.refs.length
      if (count <= remaining) {
        files.push(prior)
        remaining -= count
        reused++
        return
      }
    }
    files.push(row)
    queue.push({ row, source })
    bytes += row.bytes
    if (queue.length >= 32 || bytes >= 2 * 1024 * 1024) flush()
  })
  flush()
  const deleted = [...old.keys()]
  const changes = { added: added.length, changed: changed.length, removed: deleted.length,
    sample: [...changed, ...deleted, ...added].slice(0, 40) }
  return { files, scope, changes, parsed, reused }
}

// Re-resolve every candidate, including unchanged consumers of a renamed, added or removed definition.
function link(files) {
  const names = new Set(files.map(row => row.file))
  const classes = new Map(), definitions = new Map()
  function declare(map, key, value) {
    map.set(key, map.has(key) ? null : value)
  }
  const counts = { symbols: 0, references: 0, linked: 0, symbolTargets: 0, unresolved: 0, ambiguous: 0,
    dynamic: 0, filtered: 0, fallbacks: 0, truncatedFiles: 0, parsers: {} }
  for (const row of files) {
    counts.parsers[row.parser] = (counts.parsers[row.parser] ?? 0) + 1
    counts.symbols += row.symbols.length
    counts.references += row.refs.length
    counts.dynamic += row.dynamic ?? 0
    counts.filtered += row.filtered ?? 0
    if (row.fallback) counts.fallbacks++
    if (row.truncated) counts.truncatedFiles++
    const local = new Map()
    definitions.set(row.file, local)
    for (const symbol of row.symbols) {
      declare(local, symbol.name, symbol.line)
      if (symbol.key) declare(classes, symbol.key, { file: row.file, line: symbol.line })
    }
  }
  for (const row of files) {
    for (const ref of row.refs) {
      delete ref.to
      delete ref.definition
      delete ref.ambiguous
      let candidates = [], member = ref.member, declaration
      if (ref.module) {
        if (/\.php$/i.test(row.file)) {
          declaration = classes.get(ref.module)
          if (declaration) candidates.push(declaration.file)
          else if (declaration === null) ref.ambiguous = true
        } else {
          const resolve = name => localModules(row.file, name).filter(path => names.has(path))
          if (isPython(row.file) && member && member !== '*') {
            const suffix = member.split('.')
            for (let i = suffix.length; i > 0; i--) {
              const prefix = ref.module + (ref.module.endsWith('.') ? '' : '.')
              candidates = resolve(prefix + suffix.slice(0, i).join('.'))
              if (!candidates.length) continue
              member = suffix.slice(i).join('.')
              break
            }
          }
          if (!candidates.length) candidates = resolve(ref.module)
        }
      } else {
        const local = definitions.get(row.file)
        const parts = ref.scope?.split('.') ?? []
        const name = ref.name.replace(/^(?:this|self|cls)\./, '')
        do {
          const scoped = [...parts, name].join('.')
          if (local.has(scoped)) {
            candidates = [row.file]
            member = scoped
            break
          }
        } while (parts.pop())
      }
      if (ref.ambiguous || candidates.length > 1) {
        ref.ambiguous = true
        counts.ambiguous++
      } else if (candidates.length) {
        ref.to = candidates[0]
        const line = declaration?.line ?? definitions.get(ref.to).get(member)
        if (line) {
          ref.definition = line
          counts.symbolTargets++
        }
        counts.linked++
      } else counts.unresolved++
    }
  }
  return counts
}

function summary(snapshot) {
  const { revision, scanned, skipped, reached, counts, limits } = snapshot
  const warnings = reached.map(name => 'Traversal stopped or narrowed at ' + name)
  if (skipped.oversized || skipped.links || skipped.unreadable || skipped.binary)
    warnings.push('Some candidate files were skipped. Inspect skipped counts.')
  if (counts.truncatedFiles) warnings.push('Record budget reached. Narrow the scope or raise the total budget.')
  if (counts.fallbacks) warnings.push('Some requested AST parses fell back to lexical leads.')
  if (counts.ambiguous) warnings.push('Ambiguous dependency targets were omitted.')
  const coverage = {
    astFiles: (counts.parsers['python-ast'] ?? 0) + (counts.parsers['typescript-ast'] ?? 0),
    lexicalFiles: counts.parsers.lexical ?? 0, pathOnlyFiles: counts.parsers['path-only'] ?? 0,
    symbolTargets: counts.symbolTargets, fileTargets: counts.linked
  }
  return { revision, scanned, skipped, limits, reached, counts, coverage, incomplete: warnings.length > 0, warnings,
    limitations: [
      'Incomplete flags traversal, parser, ambiguity and result limits. Inspect coverage even if it is false.',
      'File coverage is limited to eligible paths. Path-only files have no symbol analysis.',
      'Static candidates only. Dynamic dispatch, aliases, external packages, generated paths and unresolved references require review.'
    ] }
}

function build(loc, options) {
  const previous = readIndex(loc.store, loc.identity, false)
  const { typescript = process.env.PROOFCLIMB_TYPESCRIPT, ...bounds } = options
  const ts = compiler(loc.root, typescript)
  const limits = { ...defaults, ...previous?.limits, ...bounds }
  const { scope, files, parsed, reused, changes } = scan(loc.root, previous, limits, true, ts)
  const counts = link(files)
  const snapshot = { format: 1, identity: loc.identity, ...scope, limits, counts, files }
  const report = { mode: 'build', ...summary(snapshot), changes, parsed, reused }
  return { snapshot, report }
}

export function impact(files, target, depth, limit) {
  const reverse = new Map()
  for (const row of files) {
    for (const ref of row.refs) {
      if (!ref.to || ref.to === row.file) continue
      if (!reverse.has(ref.to)) reverse.set(ref.to, new Map())
      const incoming = reverse.get(ref.to)
      if (!incoming.has(row.file)) incoming.set(row.file, ref)
    }
  }
  const queue = [{ file: target, depth: 0 }]
  const seen = new Set([target])
  const dependents = []
  let truncated = false
  for (const current of queue) {
    for (const [file, ref] of reverse.get(current.file) ?? []) {
      if (seen.has(file)) continue
      if (current.depth >= depth || dependents.length >= limit) {
        truncated = true
        continue
      }
      seen.add(file)
      const edge = { file, depth: current.depth + 1, via: current.file, line: ref.line,
        relation: ref.kind, kind: tests.test(file) ? 'test' : 'use' }
      dependents.push(edge)
      queue.push(edge)
    }
  }
  return { target, dependents, truncated }
}

function query(files, mode, value, { limit = 100, depth = 6 }) {
  if (mode === 'find') {
    const matches = [], term = value.toLowerCase()
    let total = 0
    for (const { file, hash, parser, symbols, refs } of files) {
      for (const item of [{ kind: 'file', name: file }, ...symbols, ...refs]) {
        if (!item.name.toLowerCase().includes(term) && !item.member?.toLowerCase().includes(term)) continue
        if (++total <= limit) matches.push({ file, parser, hash, ...item })
      }
    }
    return { matches, total, truncated: total > limit }
  }
  const target = posix.normalize(value.replaceAll('\\', '/'))
  const row = files.find(r => r.file === target)
  need(row, 'File not present in this atlas')
  if (mode === 'impact') return { hash: row.hash, ...impact(files, target, depth, limit) }
  const incoming = []
  let total = 0
  for (const source of files) {
    for (const ref of source.refs) {
      if (ref.to !== target || source === row) continue
      if (++total <= limit) incoming.push({ file: source.file, ...ref })
    }
  }
  return { ...row, incoming, symbols: row.symbols.slice(0, limit), refs: row.refs.slice(0, limit),
    truncated: !!row.truncated || Math.max(total, row.symbols.length, row.refs.length) > limit }
}

export function atlas(mode, root, store, value, options = {}) {
  validate(mode, value, options)
  const loc = locations(root, store, mode === 'build')
  if (mode === 'build') return buildLocked(loc.store, () => build(loc, options))
  const snapshot = readIndex(loc.store, loc.identity, true)
  const { scope, changes } = scan(loc.root, snapshot, snapshot.limits, false)
  const stale = snapshot.revision !== scope.revision ||
    JSON.stringify(snapshot.skipped) !== JSON.stringify(scope.skipped) ||
    JSON.stringify(snapshot.reached) !== JSON.stringify(scope.reached)
  const report = { mode, ...summary(snapshot), stale }
  if (stale) return { ...report, current: scope, changes, incomplete: true, next: 'Rebuild the atlas before querying it.' }
  if (mode === 'status') return report
  const result = query(snapshot.files, mode, value, options)
  if (result.truncated) {
    report.incomplete = true
    report.warnings.push('Result truncated by limit, depth or record budget.')
  }
  return { ...report, ...result }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [mode, root, store, ...args] = process.argv.slice(2)
    need(root && store, usage)
    const value = ['impact', 'find', 'show'].includes(mode) ? args.shift() : undefined
    const options = {}
    while (args.length) {
      const [flag, raw] = args.splice(0, 2)
      need(/^--[a-z][a-z-]*$/.test(flag) && raw, usage)
      const key = flag.slice(2).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())
      need(!Object.hasOwn(options, key), usage)
      options[key] = key === 'typescript' ? raw : /^[1-9]\d*$/.test(raw) ? Number(raw) : NaN
    }
    const result = atlas(mode, root, store, value, options)
    console.log(JSON.stringify(result, null, 2))
    if (result.stale) process.exitCode = 2
  } catch (error) {
    const reason = error.code || error instanceof SyntaxError ? 'Check paths, permissions, compiler and private atlas files.' : error.message
    console.log(JSON.stringify({ decision: 'pending', reason }))
    process.exitCode = 2
  }
}
