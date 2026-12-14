#!/usr/bin/env node
// Candidate relationships for a single investigation. Never load a project module.
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { links } from './links.mjs'
import { scan, research, tests, docs, references, localModules } from './research.mjs'
import { inventory } from './tools.mjs'

const safe = s => /^[a-z_]\w{0,79}$/i.test(s) && !/secret|password|passwd|credential|token|api_?key|private_?key|bearer/i.test(s)
const canonical = name => name.replace(/([a-z\d])([A-Z])/g, '$1_$2').toLowerCase()
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const sqlStart = /^\s*(?:SELECT\b.*\bFROM\b|UPDATE\b.*\bSET\b|INSERT\s+INTO\b|DELETE\s+FROM\b)/i
const effects = [
  ['queue', /\b(?:enqueue|dispatch|schedule|pushJob|addJob|queue)\b/i],
  ['notify', /\b(?:notify|send|sendNotification|sendMail)\b/i],
  ['cache', /\b(?:invalidate|evict|remember|forget)\b/i],
  ['event', /\b(?:emit|publish|trigger)\b/i]
]
function classify(line) {
  if (/\b(?:group\s+by|having|groupBy|(?:count|sum|avg)\s*\()/i.test(line)) return 'aggregation'
  if (/\b(?:where\w*\b|filter\s*\(|join\s+\w)/i.test(line)) return 'selection'
  if (/\b(?:except|catch|throw|raise|unless)\b/i.test(line)) return 'exception'
  if (!/\b(?:if|elif|switch|case|match|when|guard)\b|\breturn\b.*(?:[=!]=|\bis\b|(?<!=)[<>])/.test(line)) return
  if (/\b(?:role|can|permission|allow|policy|authorized)\b/i.test(line)) return 'policy'
  if (/\b(?:config|settings|flags|enabled|features)\b/i.test(line)) return 'configuration'
  return 'condition'
}

// Imports consumed by a writer or independent reader may never import the focus.
// Follow their local dependencies two levels, without pulling all callers of a generic utility.
function upstream(root, hashes, warnings, link) {
  const files = new Map(), phpClasses = new Map()
  const warn = message => warnings.add(message)
  function declare(name, path) {
    if (phpClasses.size >= 50000) return warn('PHP declaration limit reached.')
    const prior = phpClasses.get(name)
    phpClasses.set(name, prior !== undefined && prior !== path ? null : path)
  }
  scan(resolve(root), (path, code, digest) => {
    files.set(path, { code, digest })
    if (/\.php$/i.test(path)) references(path, code, () => {}, declare)
  }, warn)
  const queue = Object.keys(hashes).map(path => [path, 0])
  let added = 0, refs = 0
  for (const [path, depth] of queue) {
    const entry = files.get(path)
    if (entry?.digest !== hashes[path]) throw new Error('Source changed while mapping')
    if (!/\.(?:[cm]?[jt]sx?|py|php)$/i.test(path)) continue
    references(path, entry.code, ({ name, line }) => {
      if (++refs > 50000) return warn('Upstream reference limit reached.')
      const target = /\.php$/i.test(path) ? phpClasses.get(name) : localModules(path, name).find(p => files.has(p))
      if (target === null) return warn('Ambiguous PHP class names omitted.')
      if (!target || target === path) return
      if (!Object.hasOwn(hashes, target)) {
        if (depth >= 2 || added >= 150) return warn('Upstream file or depth limit reached.')
        hashes[target] = files.get(target).digest
        queue.push([target, depth + 1])
        added++
      }
      link(path, target, line)
    }, () => {})
  }
  return files
}

// Keep identifiers in simple SQL, never string literals or bound data.
function mask(line, sql) {
  if (/^\s*(?:\/\/|#|--|\/\*|\*)/.test(line)) return ''
  return line.replace(/(["'\x60])(?:\\.|(?!\1)[^\\])*\1|\/\/.*|#.*|--.*|\/\*.*?(?:\*\/|$)/g, (token, quote) => {
    const body = token.slice(1, -1)
    if (!quote || sql || !sqlStart.test(body)) return ' '
    return ' ' + body.replace(/'[^']*'|"[^"]*"|\$\{[^}]*\}|--.*|\/\*.*?(?:\*\/|$)/g, ' ') + ' '
  })
}

export function graph(root, file, fields = []) {
  const data = links(root, file, fields)
  const { focus } = data
  const imports = research('impact', root, focus, 8)
  const project = inventory(root)
  const warnings = new Set([...data.warnings, ...imports.warnings, ...project.warnings])
  const nodes = new Map(), edges = new Map(), rules = []
  const maxEdges = 6000, maxNodes = 2400, maxRules = 600
  function node(id, label, kind) {
    if (!nodes.has(id)) {
      if (nodes.size >= maxNodes) { warnings.add('Node limit reached. Narrow the focus.'); return }
      nodes.set(id, { id, label, kind })
    }
    return id
  }
  function edge(from, to, kind, line) {
    if (!from || !to) return
    if (edges.size >= maxEdges) { warnings.add('Edge limit reached. Narrow the focus.'); return }
    const key = JSON.stringify([from, to, kind, line])
    edges.set(key, { from, to, kind, ...(line ? { line } : {}) })
  }
  const source = path => node('file:' + path, path, docs.test(path) ? 'doc' : tests.test(path) ? 'test' : 'file')
  const field = name => node('field:' + name, name, 'field')
  const table = name => node('table:' + name, name, 'table')
  const hashes = { ...data.hashes }
  for (const [path, digest] of Object.entries(imports.hashes)) {
    if (Object.hasOwn(hashes, path) && hashes[path] !== digest) throw new Error('Source changed while mapping')
    hashes[path] = digest
  }
  source(focus)
  const files = upstream(root, hashes, warnings, (file, target, line) => edge(source(file), source(target), 'imports', line))
  for (const path of Object.keys(hashes)) {
    const fileID = source(path)
    const owned = project.workspaces.filter(w => w.directory === '.' || path.startsWith(w.directory + '/'))
    const level = w => w.directory === '.' ? 0 : w.directory.length
    const closest = Math.max(...owned.map(level))
    for (const manifest of owned.filter(w => level(w) === closest)) {
      edge(node('workspace:' + manifest.file, manifest.file, 'workspace'), fileID, 'contains')
    }
  }
  for (const ref of imports.dependents) edge(source(ref.file), source(ref.via), 'imports', ref.line)
  for (const m of data.matches) {
    const name = m.qualifier ? m.qualifier + '.' + m.field : m.field
    const id = field(name)
    edge(source(m.file), id, m.kind, m.line)
    if (m.kind === 'schema' && m.qualifier) edge(table(m.qualifier), id, 'declares', m.line)
  }

  const selected = new Map(data.fields.map(f => [canonical(f.name), f.name]))
  for (const path of Object.keys(hashes)) {
    if (docs.test(path) || tests.test(path)) continue
    const contents = files.get(path).code
    const fileID = source(path)
    const sql = /\.sql$/i.test(path)
    let line = 0
    for (const raw of contents.split('\n')) {
      line++
      const code = mask(raw, sql)
      if (!code) continue
      const symbol = code.match(/\b(?:function|def|fn|func|class|interface)\s+([A-Za-z_]\w*)\b|\b(?:const|let)\s+([A-Za-z_]\w*)\s*=\s*(?:async\s+)?(?:\([^)]*\)|\w+)\s*=>/)
      const name = symbol?.[1] ?? symbol?.[2]
      if (name && safe(name)) edge(fileID, node('symbol:' + path + ':' + line, name, 'symbol'), 'defines', line)
      for (const [, op, relation] of code.matchAll(/\b(from|join|update|insert\s+into|delete\s+from)\s+([a-z_]\w*)\b/gi)) {
        if (safe(relation) && (sql || /\b(?:select|insert|update|delete)\b/i.test(code)))
          edge(fileID, table(relation), /^(?:from|join)$/i.test(op) ? 'query' : 'write', line)
      }
      for (const invocation of code.matchAll(/\b(?:([a-z_]\w*)\s*(?:\.|->|::))?([a-z_]\w*)\s*\(/gi)) {
        const [, receiver, method] = invocation
        if (!receiver && /\b(?:function|def|fn|func)\s*$/.test(code.slice(0, invocation.index))) continue
        if (!safe(method) || receiver && !safe(receiver)) continue
        const kind = /^cache$/i.test(receiver) ? 'cache' : /^queue$/i.test(receiver) ? 'queue' :
          effects.find(([, pattern]) => pattern.test(method))?.[0]
        if (kind) {
          const target = receiver ? receiver + '.' + method : method
          edge(fileID, node('effect:' + target, target, 'effect'), kind, line)
        }
      }
      const kind = classify(code)
      if (!kind) continue
      if (rules.length >= maxRules) { warnings.add('Rule limit reached. Narrow the focus.'); continue }
      const names = new Set()
      for (const [, receiver, word] of code.matchAll(/\b(?:([a-z_]\w*)\s*(?:\??\.|->))?([a-z_]\w*)\b/gi)) {
        const match = selected.get(canonical(word))
        if (match) names.add(receiver && safe(receiver) ? receiver + '.' + match : match)
      }
      const location = path + ':' + line
      const id = node('rule:' + location, kind + ' · ' + location, 'rule')
      if (!id) continue
      edge(fileID, id, 'contains', line)
      for (const name of names) edge(id, field(name), 'uses', line)
      const operators = [...new Set(code.match(/!==?|===?|>=|<=|&&|\|\||\b(?:or|and|not|is|in|like)\b/gi) ?? [])]
      rules.push({ id, location, kind, fields: [...names], operators, status: 'candidate' })
    }
  }
  const ambiguities = data.fields.filter(f => f.qualifiers.length > 1).map(f => ({ field: f.name, qualifiers: f.qualifiers }))
  const revision = hash({ focus, fields: [...selected.values()], files: Object.entries(hashes).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0) })
  return { focus, requestedFields: [...fields], revision, hashes, nodes: [...nodes.values()], edges: [...edges.values()], rules, ambiguities,
    incomplete: !!warnings.size, warnings: [...warnings], limitations: [
      'Focused static leads only. Inspect competing rules, actual queries, jobs, clients and settings.',
      'Shared names may be unrelated. Multiline conditions, dynamic dispatch and generated code may be missed.',
      'The revision fingerprints the selected sources and field choices. Verify the environment separately.'
    ] }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [root, file, ...fields] = process.argv.slice(2)
    console.log(JSON.stringify(graph(root, file, fields), null, 2))
  } catch {
    console.error('Usage: node graph.mjs ROOT FILE [FIELD ...] with regular readable sources on a stable checkout')
    process.exitCode = 2
  }
}
