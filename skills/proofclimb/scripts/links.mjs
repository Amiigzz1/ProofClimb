#!/usr/bin/env node
// Search shared identifiers across disconnected entry points using the same bounded, read-only scan as find.
import { lstatSync } from 'node:fs'
import { posix, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { docs, scan, tests } from './research.mjs'

const maxFields = 32
const maxResults = 240
const words = /\b[A-Za-z_]\w{0,79}\b/g
const sensitive = /secret|password|passwd|credential|token|api_?key|private_?key|bearer/i
const identifier = name => typeof name === 'string' && /^[A-Za-z_]\w{0,79}$/.test(name) && !sensitive.test(name)
const canonical = name => /[A-Z]/.test(name) ? name.replace(/([a-z\d])([A-Z])/g, '$1_$2').toLowerCase() : name
const relationship = /(?:_(?:ids?|by|at|to)|(?:^|_)(?:owner|assignee|role|status|state|active|enabled|disabled|archived|deleted|suspended|visibility))$|^(?:is|can|has)_[a-z]/
const statement = /^\s*(?:select\b.*\bfrom\b|update\b.*\bset\b|insert\s+into\b)/i
const rawCall = /\b(?:raw|(?:select|where|orWhere|groupBy|orderBy|having)Raw)\(\s*$/i

// Mark SQL spans so comparisons inside WHERE do not look like assignments in host code.
// Neither marker can occur in the scanner's decoded inputs.
function embeddedSql(text, quote) {
  const code = text.replaceAll('\\' + quote, quote)
    .replace(/'(?:''|\\.|[^'\\])*(?:'|$)|"(?:""|\\.|[^"\\])*(?:"|$)|--.*|#.*|\/\*.*?(?:\*\/|$)|\$\{[^}]*(?:\}|$)/g, ' ')
    .replace(/\bAS\s+(?:\x60[^\x60]*\x60|\[[^\]]*\]|\w+)|[:@$]\w+/gi, ' ')
  return '\0' + code + '\x01'
}

// Keep field keys, indexers and common ORM selectors. Avoid treating literal values as identifiers.
function identifiers(line, sql) {
  if (/^\s*(?:\/\/|#|--|\/\*|\*)/.test(line)) return ''
  return line.replace(/(["'\x60])(?:\\.|(?!\1)[^\\])*\1|\/\/.*|#.*|\/\*.*?(?:\*\/|$)/g, (text, quote, index) => {
    if (!quote) return ' '
    const before = line.slice(Math.max(0, index - 80), index)
    const after = line.slice(index + text.length)
    const body = text.slice(1, -1)
    if (!sql && (statement.test(body) || rawCall.test(before))) return embeddedSql(body, quote)
    if ((sql && quote !== "'") || /^\s*(?::|=>)/.test(after) || /[\w\]]\[$/.test(before) ||
        /\b(?:where\w*|select|groupBy|orderBy|foreignId|references|column)\(\s*$/i.test(before) ||
        /\b(?:fillable|columns|fields)\s*[:=]\s*\[[^\]]*$/i.test(before)) return text
    return ' '
  })
}

function discover(source, sql, requested, warn) {
  const fields = new Map()
  function add(name, explicit) {
    const key = canonical(name)
    if (fields.has(key)) return
    if (fields.size >= maxFields) return warn('Field limit reached. Supply priority names explicitly.')
    fields.set(key, { name, explicit, qualifiers: new Set(), hits: 0 })
  }
  for (const name of requested) add(name, true)
  for (const line of source.split('\n')) {
    for (const [name] of identifiers(line, sql).matchAll(words)) {
      if (identifier(name) && relationship.test(canonical(name))) add(name, false)
    }
  }
  return fields
}

function kindOf(file, line, start, end) {
  if (tests.test(file)) return 'test'
  if (docs.test(file)) return 'doc'
  const after = line.slice(end).replace(/^['"\x60]?\s*\]?\s*/, '')
  const opening = line.lastIndexOf('\0', start)
  if (/\.(?:sql|prisma)$/i.test(file) || opening > line.lastIndexOf('\x01', start)) {
    if (/^(?:(?:big|small)?int(?:eger)?|text|string|varchar|timestamp|uuid|boolean)\b/i.test(after)) return 'schema'
    const before = line.slice(opening + 1, start)
    if ((/^=/.test(after) && /\bset\b(?:(?!\bwhere\b)[^;])*$/i.test(before)) ||
        /\binsert\s+into\s+\S+\s*\([^)]*$/i.test(before)) return 'write'
    return 'read'
  }
  return /^(?:=>|:=|=(?!=)|:)/.test(after) ? 'write' : 'read'
}

export function links(dir, file, requested = []) {
  if (typeof dir !== 'string' || !dir || typeof file !== 'string' || !file.trim() ||
      !Array.isArray(requested) || requested.length > maxFields || !requested.every(identifier))
    throw new Error('Invalid arguments')
  const root = resolve(dir)
  const relative = file.replaceAll('\\', '/')
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory() ||
      /^(?:\/|[a-z]:)/i.test(relative) || relative.split('/').includes('..')) throw new Error('Invalid path')
  const focus = posix.normalize(relative)
  const warnings = new Set()
  const warn = message => warnings.add(message)
  const files = new Map()
  const stats = scan(root, (path, source, hash) => files.set(path, { source, hash }), warn)
  if (!files.has(focus)) throw new Error('Unavailable focus')
  const fields = discover(files.get(focus).source, /\.sql$/i.test(focus), requested, warn)
  if (!fields.size) warn('No likely fields discovered. Supply specific identifiers or use find.')
  if (stats.skipped.links || stats.skipped.oversized || stats.skipped.unreadable || stats.skipped.binary)
    warn('Some files were unavailable. Inspect skipped counts.')
  const buckets = []
  const hashes = { [focus]: files.get(focus).hash }
  const candidates = new Set(), testFiles = new Set()
  for (const [path, { source }] of files) {
    if (!fields.size) break
    const matches = []
    const seen = new Set()
    const sql = /\.sql$/i.test(path)
    let line = 0, table
    for (const raw of source.split('\n')) {
      line++
      const text = identifiers(raw, sql)
      if (sql) {
        const ddl = text.match(/^\s*(?:create|alter)\s+table\s+(?:if\s+not\s+exists\s+)?["\x60]?(\w+)/i)
        if (ddl) table = ddl[1]
      }
      for (const word of text.matchAll(words)) {
        const field = fields.get(canonical(word[0]))
        if (!field) continue
        const start = word.index
        const prefix = text.slice(Math.max(0, start - 86), start)
        const alias = prefix.match(/\b([A-Za-z_]\w*)['"\x60]?(?:(?:\??\.|->)['"\x60]?|\[['"])$/)?.[1]
        const kind = kindOf(path, text, start, start + word[0].length)
        const context = alias ?? (kind === 'schema' ? table : undefined)
        const qualifier = identifier(context) ? context : undefined
        field.hits++
        if (qualifier && kind !== 'doc' && kind !== 'test') {
          if (field.qualifiers.size < 16) field.qualifiers.add(qualifier)
          else if (!field.qualifiers.has(qualifier)) warn('Qualifier limit reached.')
        }
        if (path !== focus && kind !== 'doc') {
          const group = kind === 'test' ? testFiles : candidates
          if (group.size < maxResults) group.add(path)
          else if (!group.has(path)) warn('Consumer or test file limit reached.')
        }
        // Keep a sample of each role, with room for other files even if one module is large.
        const key = [field.name, qualifier, kind].join('/')
        if (seen.has(key)) continue
        if (matches.length >= 64) {
          warn('Per-file match limit reached.')
          continue
        }
        seen.add(key)
        matches.push({ file: path, line, field: field.name, kind, ...(qualifier ? { qualifier } : {}) })
      }
      if (sql && text.includes(';')) table = undefined
    }
    if (matches.length) buckets.push(matches)
  }
  const matches = []
  for (let index = 0; matches.length < maxResults && index < 64; index++) {
    for (const bucket of buckets) if (bucket[index] && matches.length < maxResults) matches.push(bucket[index])
  }
  if (buckets.reduce((n, rows) => n + rows.length, 0) > matches.length) warn('Match limit reached. Narrow the project root.')
  for (const path of [...candidates, ...testFiles, ...matches.map(m => m.file)]) hashes[path] = files.get(path).hash
  const entries = [...fields.values()].map(f => ({ ...f, qualifiers: [...f.qualifiers].sort() }))
  if (entries.some(f => !f.hits)) warn('Some requested fields had no matches.')
  if (entries.some(f => f.qualifiers.length > 1)) warn('Shared field names have multiple qualifiers. Resolve each entity or alias independently.')
  return { focus, fields: entries, consumers: [...candidates], tests: [...testFiles], matches, hashes,
    ...stats, incomplete: warnings.size > 0, warnings: [...warnings], limitations: [
      'Candidate identifiers only. Verify inferred reads, writes and qualifiers in source. Unrelated entities can share field names.',
      'Samples retain one line per field, qualifier, kind and file. Dynamic names, multiline SQL, aliases and indirect effects can be missed.'
    ] }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [dir, file, ...fields] = process.argv.slice(2)
    console.log(JSON.stringify(links(dir, file, fields), null, 2))
  } catch {
    console.error('Usage: node links.mjs ROOT FILE [FIELD ...]   Use a readable project file and up to 32 plain identifiers.')
    process.exitCode = 2
  }
}
