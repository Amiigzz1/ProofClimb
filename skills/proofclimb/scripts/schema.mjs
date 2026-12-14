#!/usr/bin/env node
// Extract source declarations without loading PHP or connecting to a database.
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { pathParts } from './plan.mjs'

const sensitive = /secret|password|passwd|credential|token|api_?key|private_?key|bearer|\.env/i
const safe = text => /^[a-z_]\w{0,79}$/i.test(text ?? '') && !sensitive.test(text) ? text : null
const hash = data => createHash('sha256').update(data).digest('hex')
const pairs = new Map([['(', ')'], ['[', ']'], ['{', '}']])
function need(ok) {
  if (!ok) throw new Error('Check migration syntax, literal identifiers, file paths and parser limits.')
}

// Literals cannot act as keywords or delimiters. Keep their text only for literal identifier arguments.
function tokenize(text, php) {
  const pattern = /\s+|\/\*[\s\S]*?(?:\*\/|$)|(?:\/\/|--|#).*|'(?:\\[\s\S]|''|[^'\\])*'|"(?:\\[\s\S]|""|[^"\\])*"|\x60(?:\x60\x60|[^\x60])*\x60|\$?\w+|->|::|./gy
  const tokens = [], stack = []
  let line = 1, match
  while ((match = pattern.exec(text))) {
    const [raw] = match
    const at = line
    line += raw.split('\n').length - 1
    if (/^\s|^\/\/|^--|^#/.test(raw)) continue
    if (raw.startsWith('/*')) { need(raw.endsWith('*/')); continue }
    const quoted = /^['"\x60]/.test(raw)
    if (quoted) need(raw.length >= 2)
    const kind = quoted ? php || raw[0] === "'" ? 'string' : 'quoted' : 'code'
    const key = quoted ? '' : raw.toLowerCase()
    if (pairs.has(key)) stack.push(pairs.get(key))
    if ([')', ']', '}'].includes(key)) need(stack.pop() === key)
    need(stack.length < 80 && tokens.length < 200000)
    tokens.push({ key, kind, raw: quoted ? raw.slice(1, -1) : raw, line: at })
  }
  need(!stack.length)
  return tokens
}

function closing(tokens, start) {
  need(pairs.has(tokens[start]?.key))
  let depth = 0
  for (let i = start; i < tokens.length; i++) {
    const key = tokens[i].key
    if (pairs.has(key)) depth++
    if ([')', ']', '}'].includes(key) && --depth === 0) return i
  }
  need(false)
}
function split(tokens, separator = ',') {
  const chunks = []
  let start = 0
  for (let i = 0; i < tokens.length; i++) {
    if (pairs.has(tokens[i].key)) i = closing(tokens, i)
    else if (tokens[i].key === separator) {
      if (i > start) chunks.push(tokens.slice(start, i))
      start = i + 1
    }
  }
  if (start < tokens.length) chunks.push(tokens.slice(start))
  return chunks
}
function inside(tokens, start) {
  return tokens.slice(start + 1, closing(tokens, start))
}
const id = token => token?.kind !== 'string' && safe(token?.raw)
const literal = args => args?.length === 1 && args[0].kind === 'string' && safe(args[0].raw)
function names(tokens, php = false) {
  if (php && tokens?.[0]?.key === '[' && closing(tokens, 0) === tokens.length - 1)
    tokens = inside(tokens, 0)
  const values = split(tokens ?? []).map(t => php ? literal(t) : t.length === 1 && id(t[0]))
  need(values.length && values.every(Boolean))
  return values
}
function action(text) {
  const value = text?.toUpperCase().replace(/\s+/g, ' ')
  need(['CASCADE', 'RESTRICT', 'SET NULL', 'SET DEFAULT', 'NO ACTION'].includes(value))
  return value
}

function analyze(file, tables, relations, unresolved) {
  const location = at => ({ file, line: at.line })
  const gap = (at, reason) => unresolved.push({ ...location(at), reason })
  const declare = (at, table, operation) => {
    need(table)
    const row = { ...location(at), name: table, operation, columns: [], indexes: [] }
    tables.push(row)
    return row
  }
  const addIndex = (table, at, kind, columns) => table.indexes.push({ ...location(at), kind, columns })
  const link = (table, at, source, target, refs, extra) => {
    need(target && source.length && (!refs || refs.length === source.length))
    relations.push({ ...location(at), status: 'candidate', source: table.name, target,
      columns: source.map((column, i) => ({ source: column, target: refs?.[i] ?? null })), ...extra })
  }

  function sqlField(table, definition) {
    const at = definition[0]
    let t = definition
    if (t[0].key === 'constraint') t = t.slice(2)
    const kind = t[0]?.key
    if (['check', 'exclude'].includes(kind)) return gap(at, 'Inspect the table constraint in source')
    const foreign = kind === 'foreign'
    let columns
    if (foreign || ['primary', 'unique', 'index', 'key'].includes(kind)) {
      columns = names(inside(t, t.findIndex(x => x.key === '(')))
      if (!foreign) return addIndex(table, at, kind === 'key' ? 'index' : kind, columns)
    } else {
      const column = id(t[0])
      need(column && safe(t[1]?.raw))
      columns = [column]
      const keywords = t.map(x => x.key).join(' ')
      const primary = keywords.includes('primary key')
      table.columns.push({ ...location(at), name: column, type: t[1].key,
        nullable: primary ? null : !keywords.includes('not null') })
      if (primary) addIndex(table, at, 'primary', columns)
      if (keywords.includes('unique')) addIndex(table, at, 'unique', columns)
      if (keywords.includes('check') || keywords.includes('generated')) gap(at, 'Inspect column expression in source')
    }
    const ref = t.findIndex(x => x.key === 'references')
    if (ref < 0) { need(!foreign); return }
    const target = id(t[ref + 1])
    need(t[ref + 2]?.key !== '.')
    const refs = t[ref + 2]?.key === '(' ? names(inside(t, ref + 2)) : null
    const extra = { inferred: !refs }
    for (let i = ref + 2; i < t.length; i++) {
      if (t[i].key !== 'on') continue
      const key = t[i + 1]?.key
      need(['delete', 'update'].includes(key))
      const word = t[i + 2]?.key
      extra[key === 'delete' ? 'onDelete' : 'onUpdate'] = action(
        ['set', 'no'].includes(word) ? word + ' ' + t[i + 3]?.key : word)
    }
    link(table, at, columns, target, refs, extra)
  }

  function sql(tokens) {
    for (const stmt of split(tokens, ';')) {
      const at = stmt[0]
      try {
        need(at.key === 'create')
        const unique = stmt[1]?.key === 'unique'
        const kind = stmt[unique ? 2 : 1]?.key
        need(kind === 'table' || kind === 'index')
        let i = unique ? 3 : 2
        if (stmt[i]?.key === 'if') i += 3
        if (kind === 'index') {
          need(stmt[i + 1]?.key === 'on')
          i += 2
        }
        const tableName = id(stmt[i])
        need(stmt[i + 1]?.key === '(')
        const body = inside(stmt, i + 1)
        const table = declare(at, tableName, kind === 'table' ? 'create' : 'alter')
        if (kind === 'index') {
          addIndex(table, at, unique ? 'unique' : 'index', names(body))
          if (closing(stmt, i + 1) !== stmt.length - 1) gap(at, 'Inspect index conditions')
        } else {
          for (const part of split(body)) {
            try { sqlField(table, part) }
            catch { gap(part[0], 'Inspect unresolved SQL column or constraint') }
          }
        }
      } catch { gap(at, 'Unsupported SQL statement or dynamic target') }
    }
  }

  function phpField(table, stmt, variable) {
    const at = stmt[0]
    need(at.raw === variable)
    const calls = []
    for (let i = 1; i < stmt.length; i++) {
      need(stmt[i].key === '->' && stmt[i + 2]?.key === '(')
      calls.push({ type: stmt[i + 1].key, args: split(inside(stmt, i + 2)) })
      i = closing(stmt, i + 2)
    }
    const [{ type, args }] = calls
    const get = method => calls.find(c => c.type === method)
    const indexes = ['primary', 'index', 'unique', 'fulltext', 'spatialindex']
    if (indexes.includes(type)) return addIndex(table, at, type, names(args[0], true))
    if (['timestamps', 'timestampstz', 'nullabletimestamps'].includes(type)) {
      for (const column of ['created_at', 'updated_at'])
        table.columns.push({ ...location(at), name: column, type: 'timestamp', nullable: true })
      return
    }
    let columns
    if (type === 'foreign') columns = names(args[0], true)
    else {
      need(/^(id|foreignid|foreignuuid|foreignulid|uuid|ulid|(?:big|tiny|medium|small)?increments|(?:unsigned)?(?:big|tiny|medium|small)?integer|(?:long|medium|tiny)?text|string|char|binary|date(?:time)?(?:tz)?|time(?:stamp)?(?:tz)?|year|boolean|enum|set|double|float|decimal|jsonb?|softdeletes(?:tz)?)$/.test(type))
      const col = args.length ? literal(args[0]) : type === 'id' ? 'id' : type.startsWith('softdeletes') && 'deleted_at'
      need(col)
      columns = [col]
      const nullable = get('nullable')
      if (nullable && get('constrained') && calls.indexOf(nullable) > calls.indexOf(get('constrained')))
        gap(at, 'Verify nullability applied after a foreign constraint')
      if (nullable?.args.length) need(['true', 'false'].includes(nullable.args[0][0]?.key) && nullable.args[0].length === 1)
      table.columns.push({ ...location(at), name: col, type,
        nullable: type.startsWith('softdeletes') || !!nullable && nullable.args[0]?.[0]?.key !== 'false' })
      if (type === 'id' || type.endsWith('increments')) addIndex(table, at, 'primary', columns)
      for (const method of indexes) if (get(method)) addIndex(table, at, method, columns)
    }
    const extra = { inferred: false }
    for (const call of calls.slice(1)) {
      const match = /^(cascade|restrict|null|noaction)?on(delete|update)$/.exec(call.type)
      if (match) {
        const value = ({ null: 'SET NULL', noaction: 'NO ACTION' })[match[1]] || match[1] || literal(call.args[0])
        extra[match[2] === 'delete' ? 'onDelete' : 'onUpdate'] = action(value)
      } else if (![...indexes, 'references', 'on', 'constrained', 'nullable', 'default',
        'unsigned', 'after', 'first', 'comment', 'usecurrent'].includes(call.type)) {
        gap(at, 'Inspect unsupported Blueprint modifier')
      }
    }
    const inferred = get('constrained')
    if (inferred) {
      const params = new Map()
      for (const [i, arg] of inferred.args.entries()) {
        const named = arg[1]?.key === ':'
        const key = named ? arg[0].key : ['table', 'column', 'indexname'][i]
        need(['table', 'column', 'indexname'].includes(key) && !params.has(key))
        params.set(key, literal(named ? arg.slice(2) : arg))
      }
      let target = params.get('table')
      const key = params.has('column') ? params.get('column') : 'id'
      need(key)
      if (!params.has('table')) {
        const stem = columns[0].replace(/_id$/, '')
        need(stem !== columns[0])
        target = safe(/[^aeiou]y$/i.test(stem) ? stem.slice(0, -1) + 'ies' : stem + 's')
        extra.inferred = true
      }
      link(table, at, columns, target, [key], extra)
    } else if (type === 'foreign' || get('references') || get('on')) {
      link(table, at, columns, literal(get('on')?.args[0]), names(get('references')?.args[0], true), extra)
    }
  }

  function migration(tokens) {
    let up = false, down = false
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].key !== 'function' || !['up', 'down'].includes(tokens[i + 1]?.key)) continue
      const start = tokens.findIndex((x, j) => j > i && x.key === '{')
      const end = closing(tokens, start)
      if (tokens[i + 1].key === 'up') {
        up = true
        parseUp(tokens.slice(start + 1, end))
      } else down = true
      i = end
    }
    if (!up && down) gap(tokens[0], 'Only rollback code supplied')
    else if (!up) parseUp(tokens)
  }
  function parseUp(tokens) {
    let seen = false
    for (let i = 0; i < tokens.length; i++) {
      const at = tokens[i]
      if (at.key === 'db' && tokens[i + 1]?.key === '::') gap(at, 'Review raw database operation')
      if (['if', 'foreach', 'while', 'switch'].includes(at.key)) gap(at, 'Conditional migration requires review')
      if (at.key !== 'schema' || tokens[i + 1]?.key !== '::') continue
      seen = true
      try {
        const method = tokens[i + 2]?.key
        need(['create', 'table'].includes(method))
        const [target, callback] = split(inside(tokens, i + 3))
        const table = declare(at, literal(target), method === 'create' ? 'create' : 'alter')
        const variable = callback.find(x => x.raw.startsWith('$'))?.raw
        const body = inside(callback, callback.findIndex(x => x.key === '{'))
        need(variable)
        for (const stmt of split(body, ';')) {
          try { phpField(table, stmt, variable) }
          catch { gap(stmt[0], 'Inspect dynamic or unsupported Blueprint declaration') }
        }
        i = closing(tokens, i + 3)
      } catch { gap(at, 'Unresolved Schema operation or table name') }
    }
    if (!seen) gap(tokens[0] ?? { line: 1 }, 'No supported Schema declaration')
  }
  return { migration, sql }
}

export function schema(root, files) {
  root = resolve(root)
  need(lstatSync(root).isDirectory() && files.length && files.length <= 256)
  const tables = [], relations = [], unresolved = [], inputs = [], seen = new Set()
  let size = 0
  for (const input of files) {
    const file = relative(root, resolve(root, input)).split(sep).join('/')
    need(!sensitive.test(file) && /\.(php|sql)$/i.test(file) && !seen.has(file))
    seen.add(file)
    let path = root
    for (const part of pathParts(file)) {
      path = join(path, part)
      need(!lstatSync(path).isSymbolicLink())
    }
    const stat = lstatSync(path)
    size += stat.size
    need(stat.isFile() && stat.size <= 1024 * 1024 && size <= 16 * 1024 * 1024)
    const bytes = readFileSync(path)
    inputs.push({ path: file, hash: hash(bytes) })
    const php = /\.php$/i.test(file)
    const parser = analyze(file, tables, relations, unresolved)
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (php && text.includes('<<<') || !php && /\$[A-Za-z_0-9]*\$/.test(text)) {
      unresolved.push({ file, line: 1, reason: 'Inspect heredoc or dollar-quoted SQL separately' })
      continue
    }
    const tokens = tokenize(text, php)
    if (!tokens.length) unresolved.push({ file, line: 1, reason: 'No source declarations' })
    if (php) parser.migration(tokens)
    else parser.sql(tokens)
  }
  const declared = new Set(tables.filter(t => t.operation === 'create').map(t => t.name))
  const externalTargets = [...new Set(relations.map(r => r.target).filter(t => !declared.has(t)))]
  const warnings = ['Source declarations are candidates. Verify actual schema, applied migration order and runtime effects.',
    'Inferred names use simple conventions. Review irregular plurals, overrides and external targets.']
  const pending = unresolved.length || !tables.length
  return { decision: pending ? 'pending' : 'mapped', layer: 'source', revision: hash(JSON.stringify(inputs)),
    files: inputs, tables, relations, externalTargets, unresolved, warnings }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [root, ...files] = process.argv.slice(2)
    const report = schema(root, files)
    console.log(JSON.stringify(report, null, 2))
    if (report.decision === 'pending') process.exitCode = 2
  } catch {
    console.log(JSON.stringify({ decision: 'pending', reason: 'Use schema ROOT FILE... with regular PHP or SQL migration files under ROOT. Check syntax and limits.' }))
    process.exitCode = 2
  }
}
