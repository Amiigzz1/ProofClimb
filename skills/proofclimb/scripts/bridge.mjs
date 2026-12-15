#!/usr/bin/env node
// Read-only links between source locations. A candidate edge never implies a live request.
import { lstatSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { need, scanAtlas } from './atlas-scan.mjs'
import { docs, tests } from './research.mjs'

const usage = 'bridge ROOT [--path /api/items/{id}] [--method GET] [--api-prefix /api] [--limit N]'
const verbs = ['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS']
const bounds = { maxEntries: 120000, maxFiles: 30000, maxDepth: 48, maxFileBytes: 1024 * 1024, maxBytes: 64 * 1024 * 1024 }
const reserved = /secret|password|passwd|credential|token|api_?key|private_?key|bearer/i
const id = v => typeof v === 'string' && /^[A-Za-z_]\w{0,79}$/.test(v) && !reserved.test(v)
const classId = v => v && v.length <= 240 && v.split('\\').every(id)
const prop = node => node?.s ?? node?.v
const atom = nodes => nodes?.length === 1 ? nodes[0] : undefined
const literal = nodes => atom(nodes)?.s
const at = (file, node) => ({ file, line: node.line })
const cleanPath = value => {
  if (typeof value !== 'string' || value.length > 300 || !value.startsWith('/') ||
      value.startsWith('//') || reserved.test(value)) return
  if (value === '/') return '/'
  const parts = value.replace(/\/$/, '').slice(1).split('/')
  if (parts.length <= 32 && parts.every(p => /^(?:[a-zA-Z0-9_-][\w.-]{0,63}|\{[a-zA-Z_]\w{0,40}\??\})$/.test(p)))
    return '/' + parts.join('/')
}
function options(args) {
  const opts = { apiPrefix: '/api', limit: 80 }
  const seen = new Set()
  while (args.length) {
    const k = args.shift(), value = args.shift()
    need(value && !seen.has(k), usage)
    seen.add(k)
    if (k === '--limit') {
      need(/^[1-9]\d{0,2}$/.test(value) && Number(value) <= 300, usage)
      opts.limit = Number(value)
    } else if (k === '--method') {
      need(verbs.includes(value.toUpperCase()), usage)
      opts.method = value.toUpperCase()
    } else {
      need(['--api-prefix','--path'].includes(k) && cleanPath(value), usage)
      if (k === '--path') opts.path = cleanPath(value)
      else {
        need(!value.includes('{'), usage)
        opts.apiPrefix = cleanPath(value)
      }
    }
  }
  return opts
}

// Collapse paired delimiters, so inner commas and words in comments or literals
// cannot turn into call sites. Unsupported syntax is a gap, never executable code.
const close = new Map([['(',')'],['[',']'],['{','}']])
export function lex(source, php, sqlStructure=false) {
  const tokens = [], stack = []
  let group = tokens, line = 1, count = 0
  const pattern = /\s+|\/\/[^\n\r]*|\/\*[\s\S]*?(?:\*\/|$)|\\?[A-Za-z_]\w*(?:\\[A-Za-z_]\w*)*|\$\w+|\d+|\.\.\.|->|::|=>|\?\.|===?|!==?|>=|<=|./gy
  let m
  while ((m = pattern.exec(source))) {
    let v = m[0]
    if (php && v === '#' && source[pattern.lastIndex] !== '[') {
      const end = source.indexOf('\n', pattern.lastIndex)
      pattern.lastIndex = end < 0 ? source.length : end
      continue
    }
    const token = { v, line }
    if (/^\s|^\/[/*]/.test(v)) {
      if (v.startsWith('/*') && !v.endsWith('*/')) throw new Error()
      line += v.split('\n').length - 1
      continue
    }
    if (++count > 100000 || stack.length >= 80) throw new Error()
    const regex = v === '/' && !php && (!group.length || ['=', 'return', ',', ':', '=>', ';', '!', '||'].includes(group.at(-1).v))
    if (php && v === '<' && source.startsWith('<<', pattern.lastIndex)) throw new Error()
    if (['"', "'", '\x60'].includes(v) || regex) {
      const start = pattern.lastIndex
      let i = start, bracket = false
      for (; i < source.length; i++) {
        if (source[i] === '\\') { i++; continue }
        if (regex && source[i] === '[') bracket = true
        if (regex && source[i] === ']') bracket = false
        if (source[i] === v && !bracket) break
      }
      if (i >= source.length) throw new Error()
      const content = source.slice(start, i)
      line += content.split('\n').length - 1
      pattern.lastIndex = i + 1
      token.v = ''
      if(sqlStructure && php && v==='"' && content.length<=1024 &&
         /^\s*(?:UPDATE|DELETE\s+FROM)\s/i.test(content) && content.includes('$'))
        token.sql=content.replace(/\$\w+/g,'dynamic_value')
      if (!regex && content.length <= 1024 && !content.includes('\\') &&
          !(php && v === '"' && content.includes('$'))) {
        token.s = content
        token.template = v === '\x60'
      }
    }
    if (close.has(v)) {
      group.push(token)
      stack.push([group, close.get(v)])
      group = token.children = []
    } else if ([')', ']', '}'].includes(v)) {
      const parent = stack.pop()
      if (parent?.[1] !== v) throw new Error()
      group = parent[0]
    } else group.push(token)
  }
  if (stack.length) throw new Error()
  return tokens
}

export function split(group, separator = ',') {
  const result = []
  let start = 0
  for (let i = 0; i <= group.length; i++) {
    if (i < group.length && group[i].v !== separator) continue
    if (i > start) result.push(group.slice(start, i))
    start = i + 1
  }
  return result
}

const args = node => node?.v === '(' ? split(node.children) : []
function objectFields(node, php) {
  const fields = new Map()
  if (node?.v !== (php ? '[' : '{')) return { fields, open: true }
  let open = false
  for (const chunk of split(node.children)) {
    const key = php ? chunk[0].s : prop(chunk[0])
    const shorthand = !php && chunk.length === 1 && id(chunk[0].v)
    if (!id(key) || !(shorthand || chunk[1]?.v === (php ? '=>' : ':')) || fields.has(key)) {
      open = true
      continue
    }
    fields.set(key, { line: chunk[0].line, value: chunk.slice(2) })
  }
  return { fields, open }
}
function fieldsOf(shape) {
  return Array.from(shape.fields, ([name, { line }]) => ({ name, line })).slice(0, 40)
}

function phpContext(nodes) {
  const imports = new Map()
  let namespace = '', namespaces = 0
  for (const [i, node] of nodes.entries()) {
    const name = nodes[i + 1]?.v?.replace(/^\\/, '')
    if (node.v === 'namespace') {
      if (++namespaces > 1 || !classId(name) || nodes[i + 2]?.v !== ';') throw new Error()
      namespace = name
    }
    if (node.v === 'use' && classId(name)) {
      const alias = nodes[i + 2]?.v === 'as' ? nodes[i + 3]?.v : name.split('\\').at(-1)
      if (id(alias)) imports.set(alias, name)
    }
  }
  return function qualify(raw) {
    if (!raw) return
    const qualified = raw.startsWith('\\')
    raw = raw.replace(/^\\/, '')
    if (!classId(raw)) return
    const [base, ...tail] = raw.split('\\')
    if (qualified) return raw
    if (imports.has(base)) return [imports.get(base), ...tail].join('\\')
    return namespace ? namespace + '\\' + raw : raw
  }
}

const resourceActions = [
  ['GET','index',''], ['GET','create','/create'], ['POST','store',''],
  ['GET','show','/{id}'], ['GET','edit','/{id}/edit'],
  ['PUT','update','/{id}'], ['PATCH','update','/{id}'], ['DELETE','destroy','/{id}']
]
function joinRoute(prefix, segment) {
  if (typeof segment !== 'string' || segment.startsWith('//')) return
  return cleanPath((prefix === '/' ? '' : prefix) + '/' + segment.replace(/^\//, ''))
}
const list = v => atom(v)?.v === '[' ? split(atom(v).children).map(literal) : [literal(v)]
const routeName = value => typeof value === 'string' && /^[a-zA-Z_][\w.-]{0,119}$/.test(value) &&
  !reserved.test(value) ? value : undefined

function routeFile(nodes, file, qualify, base, add, gap) {
  const reference = value => value?.length === 3 && value[1].v === '::' &&
    value[2].v === 'class' ? qualify(value[0].v) : undefined
  function walk(items, prefix, controller, groupName = '') {
    for (let i = 0; i < items.length; i++) {
      const n = items[i]
      if (!['Route','\\Illuminate\\Support\\Facades\\Route'].includes(n.v) || items[i + 1]?.v !== '::') continue
      const loc = at(file, n)
      const chain = []
      let j = i + 1
      while (['::','->'].includes(items[j]?.v) && items[j + 2]?.v === '(') {
        chain.push({ name: items[j + 1].v, values: args(items[j + 2]) })
        j += 3
      }
      i = j - 1
      let scope = prefix, target = controller, section = groupName
      const namePart = chain.find(c => ['name','as'].includes(c.name))
      if (namePart) {
        const value = routeName(literal(namePart.values[0]))
        section = value && groupName !== null ? groupName + value : null
      }
      const named = namePart && routeName(section)
      for (const { name, values } of chain) {
        const [first, second] = values
        if (name === 'prefix') {
          scope = joinRoute(scope, literal(first))
          if (!scope) { gap(loc, 'dynamic-prefix'); break }
        } else if (name === 'controller') {
          target = reference(first)
          if (!target) { gap(loc, 'dynamic-controller'); break }
        } else if (name === 'group') {
          if (second) {
            const config = objectFields(atom(first), true)
            if (config.open) { gap(loc, 'dynamic-group'); break }
            const get = key => config.fields.get(key)?.value
            if (get('as')) {
              const value = routeName(literal(get('as')))
              section = value && section !== null ? section + value : null
            }
            if (get('prefix')) scope = joinRoute(scope, literal(get('prefix')))
            if (get('controller')) target = reference(get('controller'))
            if (!scope || (get('controller') && !target)) { gap(loc, 'dynamic-group'); break }
          }
          const body = (second ?? first)?.at(-1)
          if (body?.v === '{') walk(body.children, scope, target, section)
          else gap(loc, 'external-group')
          break
        } else if (['resource','apiResource'].includes(name)) {
          const path = joinRoute(scope, literal(first))
          const owner = reference(second)
          const include = chain.find(item => item.name === 'only')
          const exclude = chain.find(item => item.name === 'except')
          const names = item => item?.values.flatMap(list)
          const only = names(include), except = names(exclude)
          if (!path || !owner || literal(first).includes('.') || values[2] ||
              only?.some(x => !id(x)) || except?.some(x => !id(x)) ||
              chain.some(item => ['shallow','scoped','singleton','creatable'].includes(item.name))) {
            gap(loc, 'unsupported-resource')
            break
          }
          for (const [method, action, suffix] of resourceActions) {
            if (name === 'apiResource' && ['create','edit'].includes(action)) continue
            if (only && !only.includes(action) || except?.includes(action)) continue
            const resource = literal(first).replace(/^\//, '')
            const key = id(resource) && section !== null && !chain.some(c => c.name === 'names')
              ? routeName(section + resource + '.' + action) : undefined
            add({ ...loc, method, path: path + suffix, controller: owner, action, resource: true,
              ...(key && { name: key }) })
          }
          break
        } else if (verbs.includes(name.toUpperCase()) || ['match','any'].includes(name)) {
          const methods = name === 'any' ? verbs : name === 'match'
            ? list(first).map(v => v?.toUpperCase()) : [name.toUpperCase()]
          const [address, binding] = values.slice(name === 'match' ? 1 : 0)
          const path = joinRoute(scope, literal(address))
          if (!path || methods.some(m => !verbs.includes(m))) { gap(loc, 'dynamic-route'); break }
          let owner = reference(binding), action
          if (owner) action = '__invoke'
          else if (atom(binding)?.v === '[') {
            const [cls, fn] = split(atom(binding).children)
            owner = reference(cls)
            action = literal(fn)
          } else if (target) {
            owner = target
            action = literal(binding)
          }
          if (!owner || !id(action)) { owner = action = null; gap(loc, 'unresolved-binding') }
          for (const method of methods) add({ ...loc, method, path, controller: owner, action, ...(named && { name: named }) })
          break
        } else if (!['middleware','withoutMiddleware','name','where','as'].includes(name)) {
          gap(loc, 'unsupported-route-chain')
          break
        }
      }
    }
  }
  walk(nodes, base)
}

function params(node, qualify) {
  const result = new Map()
  for (const param of args(node)) {
    const i = param.findIndex(t => t.v.startsWith('$'))
    if (i < 1) continue
    const type = qualify(param[i - 1].v)
    if (type && /^[A-Z]/.test(type.split('\\').at(-1)))
      result.set(param[i].v, { type, line: param[i].line })
  }
  return result
}

function validation(node, file) {
  const { fields } = objectFields(node, true)
  const rules = []
  for (const [name, { line, value }] of fields) {
    const parts = list(value).flatMap(v => v?.split('|') ?? [])
    const required = parts.includes('required') && !parts.includes('sometimes')
    rules.push({ name, file, line, required })
    if (rules.length >= 40) break
  }
  return rules
}

function phpMethod(file, name, body, parameters, properties, qualify) {
  const calls = [], rules = [], inputs = [], requests = [], shapes = []
  const requestVars = new Set(['$request'])
  for (const [variable, item] of parameters) {
    if (item.type.endsWith('Request')) {
      requestVars.add(variable)
      if (item.type.split('\\').at(-1) !== 'Request') requests.push(item)
    }
  }
  function visit(items) {
    for (const [i, n] of items.entries()) {
      const next = items[i + 1], member = items[i + 2], paren = items[i + 3]
      if (n.v === 'return') {
        if (name === 'rules' && next?.v === '[' && items[i + 2]?.v === ';') {
          rules.push(...validation(next, file))
        } else {
          let value, status = 200
          if (next?.v === '[' && items[i + 2]?.v === ';') value = next
          if (next?.v === 'response' && member?.v === '(' && paren?.v === '->' &&
              items[i + 4]?.v === 'json') {
            const [payload, code] = args(items[i + 5])
            value = atom(payload)
            if (code) status = /^[1-5]\d\d$/.test(atom(code)?.v) ? Number(atom(code).v) : null
            if (items[i + 6]?.v !== ';') status = null
          }
          const shape = objectFields(value, true)
          shapes.push({ keys: fieldsOf(shape), open: shape.open || shape.fields.size > 40, status: value ? status : null })
        }
      }
      if (next?.v === '->' && paren?.v === '(') {
        const values = args(paren)
        if (member.v === 'validate' && (requestVars.has(n.v) || n.v === '$this'))
          rules.push(...validation(atom(values[n.v === '$this' ? 1 : 0]), file))
        if (requestVars.has(n.v) && ['input','get','query','string','integer','boolean'].includes(member.v) &&
            id(literal(values[0]))) inputs.push({ name: literal(values[0]), line: n.line })
      }
      if (['::','->'].includes(next?.v) && id(member?.v) && paren?.v === '(' && calls.length < 30) {
        const property = items[i - 2]?.v === '$this' && items[i - 1]?.v === '->'
        const type = next.v === '::' ? qualify(n.v)
          : property ? properties.get('$' + n.v)?.type : parameters.get(n.v)?.type
        if (type && !type.endsWith('Request') && !['self','static','parent'].includes(type))
          calls.push({ line: n.line, type, method: member.v })
      }
      if (n.children) {
        const nested = n.v === '{' && items[i - 1]?.v === '(' &&
          ['function','use'].includes(items[i - 2]?.v)
        if (!nested) visit(n.children)
      }
    }
  }
  visit(body)
  return { rules: rules.slice(0, 40), inputs: inputs.slice(0, 40), requests: requests.slice(0, 6),
    calls, response: shapes.length === 1 ? shapes[0] : { keys: [], open: true } }
}

function phpClasses(nodes, file, qualify, add, gap) {
  for (const [i, token] of nodes.entries()) {
    if (token.v !== 'class' || nodes[i - 1]?.v === '::' || !id(nodes[i + 1]?.v)) continue
    const type = qualify(nodes[i + 1].v)
    const body = nodes.slice(i + 2, i + 40).find(n => n.v === '{')
    if (!type || !body) { gap(at(file, token), 'unsupported-class'); continue }
    const items = body.children, methods = new Map(), properties = new Map()
    for (const [j, n] of items.entries()) {
      if (n.v === 'function' && items[j + 1]?.v === '__construct') {
        for (const [key, value] of params(items[j + 2], qualify)) properties.set(key, value)
      } else if (n.v.startsWith('$') && items[j + 1]?.v === ';') {
        const type = qualify(items[j - 1]?.v)
        if (type && /^[A-Z]/.test(type.split('\\').at(-1))) properties.set(n.v, { type, line: n.line })
      }
    }
    for (const [j, n] of items.entries()) {
      const method = items[j + 1]?.v
      if (n.v !== 'function' || !id(method) || items[j + 2]?.v !== '(') continue
      const body = items.slice(j + 3, j + 20).find(t => ['{',';'].includes(t.v))
      if (!body?.children) continue
      const parameters = params(items[j + 2], qualify)
      const facts = phpMethod(file, method, body.children, parameters, properties, qualify)
      methods.set(method, methods.has(method) ? null : { ...at(file, n), ...facts })
    }
    add(type, { ...at(file, token), methods })
  }
}

// A path expression can contain a placeholder for one segment, never a
// wildcard host or an arbitrary number of segments. Discard queries and hashes.
function clientPath(values) {
  if (!values?.length || values.length > 32 || typeof values[0].s !== 'string') return
  let value = ''
  for (const [i, item] of values.entries()) {
    if (i % 2) {
      if (item.v !== '+') return
    } else if (item.s !== undefined) {
      value += item.template ? item.s.replace(/\$\{[a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)*\}/g, '{value}') : item.s
    } else if (id(item.v)) value += '{value}'
    else return
  }
  if (values.length % 2 === 0) return
  return cleanPath(value.split(/[?#]/, 1)[0])
}


// Associate a direct status check with the exact request binding. A failed
// request can have a different payload even when a controller only returns 200.
function markBranch(items, i, results, branches) {
  const expr = items[i + 1]
  if (expr?.v !== '(') return
  const parts = expr.children.map(node => node.v)
  const negated = parts[0] === '!'
  if (negated) parts.shift()
  const [variable, dot, key, op, value] = parts
  const binding = results.get(variable)
  if (!binding || binding.kind === 'body' || dot !== '.') return
  const guard = { line: items[i].line, key }
  if (key === 'ok' && binding.kind === 'fetch' && parts.length === 3) {
    guard.positive = !negated
  } else if (key === 'status' && !negated && parts.length === 5 &&
             ['==','===','!=','!==','<','>','<=','>='].includes(op) && /^[1-5]\d\d$/.test(value)) {
    guard.positive = true
    guard.op = op
    guard.status = Number(value)
  } else return

  function mark(start, condition) {
    const first = items[start]
    if (!first) return
    let end = start + 1
    if (['return','throw'].includes(first.v)) {
      while (end < items.length && items[end].v !== ';' && items[end].v !== 'else' &&
             items[end].line === first.line) end++
    } else if (first.v !== '{') return
    for (let j = start; j < end; j++) branches.set(j, { client: binding.client, guard: condition })
    return end + (items[end]?.v === ';' ? 1 : 0)
  }
  const end = mark(i + 2, guard)
  if (end && items[end]?.v === 'else') mark(end + 1, { ...guard, positive: !guard.positive })
}

function accepts(guard, status) {
  if (guard.key === 'ok') return (status >= 200 && status < 300) === guard.positive
  const matches = {
    '==': status === guard.status, '===': status === guard.status,
    '!=': status !== guard.status, '!==': status !== guard.status,
    '<': status < guard.status, '>': status > guard.status,
    '<=': status <= guard.status, '>=': status >= guard.status
  }
  return matches[guard.op] === guard.positive
}

function jsFile(nodes, file, add, gap) {
  const aliases = new Set(['axios'])
  for (const [i, n] of nodes.entries()) {
    if (n.v === 'import' && id(nodes[i + 1]?.v) && nodes[i + 2]?.v === 'from' &&
        nodes[i + 3]?.s === 'axios') aliases.add(nodes[i + 1].v)
  }
  function visit(items, inherited, outerBranch) {
    const results = new Map(inherited), branches = new Map()
    for (const [i, n] of items.entries()) {
      if (n.v === 'if') markBranch(items, i, results, branches)
      const branch = branches.get(i) ?? outerBranch
      if (n.children) {
        const newFunction = n.v === '{' && (items[i - 1]?.v === '=>' ||
          items[i - 1]?.v === '(' && !['if','switch','while','for'].includes(items[i - 2]?.v))
        visit(n.children, newFunction ? undefined : results, newFunction ? undefined : branch)
      }
      const previous = items[i - 1]?.v, next = items[i + 1]?.v
      if (['.','?.'].includes(previous)) continue
      if (next === '=') results.delete(n.v)
      const assigned = previous === 'await' && items[i - 2]?.v === '=' ? items[i - 3]?.v : null
      const binding = results.get(n.v)
      if (binding && ['.','?.'].includes(next)) {
        const key = items[i + 2]?.v
        if (binding.kind === 'fetch' && key === 'json' && items[i + 3]?.v === '(' && id(assigned)) {
          results.set(assigned, { kind: 'body', client: binding.client })
        } else {
          const field = binding.kind === 'body' ? key
            : binding.kind === 'axios' && key === 'data' && ['.','?.'].includes(items[i + 3]?.v)
              ? items[i + 4]?.v : null
          if (id(field) && binding.client.reads.length < 40) {
            const conditional = branch?.client === binding.client ? { guard: branch.guard } : {}
            binding.client.reads.push({ name: field, line: n.line, ...conditional })
          }
        }
      }
      const axios = aliases.has(n.v)
      if (!axios && n.v !== 'fetch' || previous === 'function') continue
      const receiver = axios && next === '.'
      const dot = receiver && items[i + 2]?.v !== 'request'
      let position = i + (receiver ? 3 : 1)
      if (items[position]?.v === '<') {
        let depth = 0
        for (let k = position; k < position + 32 && k < items.length; k++) {
          if (items[k].v === '<') depth++
          if (items[k].v === '>' && --depth === 0) { position = k + 1; break }
        }
      }
      const call = items[position]
      if (call?.v !== '(') continue
      const [first, second] = args(call)
      const configForm = axios && !dot && atom(first)?.v === '{'
      const config = configForm ? first : second
      const shape = objectFields(atom(config), false)
      const option = key => shape.fields.get(key)?.value
      const address = configForm ? option('url') : first
      const path = clientPath(address)
      const named = address?.length === 2 && address[0].v === 'route' && routeName(literal(args(address[1])[0]))
      const loc = at(file, n)
      if (!path && !named) { gap(loc, 'dynamic-or-nonlocal-path'); continue }
      if (!dot && config && shape.open) { gap(loc, 'dynamic-client-options'); continue }
      const method = (dot ? items[i + 2]?.v : option('method') ? literal(option('method')) : 'GET')?.toUpperCase()
      if (!verbs.includes(method)) { gap(loc, 'dynamic-client-method'); continue }
      const body = axios ? dot ? ['POST','PUT','PATCH'].includes(method) ? second : option('data')
        : option('data') : option('body')
      const payload = body?.[0]?.v === 'JSON' && body[1]?.v === '.' && body[2]?.v === 'stringify' &&
        body.length === 4 && args(body[3]).length === 1 ? atom(args(body[3])[0]) : atom(body)
      const sent = objectFields(payload, false)
      const client = { ...loc, kind: axios ? 'axios' : 'fetch', ...(named ? { name: named } : { path }), method, sends: fieldsOf(sent),
        openBody: sent.open || sent.fields.size > 40, reads: [] }
      if (id(assigned) && results.size < 256) results.set(assigned, { kind: client.kind, client })
      add(client)
    }
  }
  visit(nodes)
}

function matchingPath(left, right) {
  const shorter = Math.min(left.length, right.length)
  for (let i = 0; i < shorter; i++) {
    if (left[i] !== right[i] && !left[i].startsWith('{') && !right[i].startsWith('{')) return false
  }
  const longer = left.length > right.length ? left : right
  for (let i = shorter; i < longer.length; i++) if (!longer[i].endsWith('?}')) return false
  return true
}
const pieces = value => value === '/' ? [] : value.slice(1).split('/')

function traceAction(route, classes, client) {
  if (!route.controller) return { state: 'unresolved-action' }
  const owner = classes.get(route.controller)
  const target = owner?.methods.get(route.action)
  if (owner === null || target === null) return { state: 'ambiguous-action' }
  if (!target) return { state: 'unresolved-action' }
  function callSite(caller, call, follow = false) {
    const cls = classes.get(call.type), method = cls?.methods.get(call.method)
    const result = { file: caller.file, ...call }
    if (cls === null || method === null) result.state = 'ambiguous'
    else if (!cls) result.state = 'unresolved'
    else {
      result.classAt = at(cls.file, cls)
      result.state = method ? 'candidate' : 'class-only'
      if (method) {
        result.methodAt = at(method.file, method)
        if (follow) result.calls = method.calls.slice(0, 6).map(item => callSite(method, item))
      }
    }
    return result
  }
  const validation = [...target.rules]
  const formRequests = target.requests.map(item => {
    const method = classes.get(item.type)?.methods.get('rules')
    if (method) validation.push(...method.rules)
    return { ...item, rulesAt: method ? at(method.file, method) : null }
  })
  const action = { ...at(target.file, target), validation: validation.slice(0, 40),
    inputs: target.inputs, response: target.response, formRequests,
    calls: target.calls.slice(0, 12).map(call => callSite(target, call, true)) }
  const differences = [], conditionalReads = []
  if (client && !client.openBody) {
    for (const key of action.validation) {
      if (key.required && !client.sends.some(field => field.name === key.name))
        differences.push({ kind: 'required-key-not-in-literal-body', field: key.name, file: key.file, line: key.line })
    }
  }
  if (client && !target.response.open) {
    for (const field of client.reads) {
      const status = target.response.status
      if (field.guard && (status == null || !accepts(field.guard, status))) {
        conditionalReads.push({ ...field, reason: status == null ? 'unknown-response-status' : 'other-response-status' })
        continue
      }
      if (!target.response.keys.some(key => key.name === field.name))
        differences.push({ kind: 'read-key-not-in-literal-response', field: field.name, file: client.file, line: field.line })
    }
  }
  return { state: 'candidate', action, differences, conditionalReads }
}

export function bridge(dir, ...flags) {
  const opts = options(flags)
  need(typeof dir === 'string' && dir && lstatSync(resolve(dir), { throwIfNoEntry: false })?.isDirectory(), usage)
  const root = realpathSync.native(dir)
  const routes = [], clients = [], classes = new Map(), gaps = []
  const reached = new Set()
  let gapCount = 0, methods = 0, parsed = 0
  function gap(loc, reason) {
    gapCount++
    if (gaps.length < Math.min(opts.limit, 80)) gaps.push({ ...loc, reason })
  }
  const record = (list, name) => item => {
    if (list.length >= 4000) reached.add(name)
    else list.push(item)
  }
  const scan = scanAtlas(root, bounds, ({ file }, source) => {
    if (tests.test(file) || docs.test(file) || /\.blade\.php$/i.test(file)) return
    const php = /\.php$/i.test(file)
    const component = /\.(vue|svelte)$/i.test(file)
    if (!php && !component && !/\.[cm]?[jt]sx?$/i.test(file)) return
    if (!php && !/\b(?:fetch|axios)\b/.test(source)) return
    if (php && !/^\s*<\?php\b/i.test(source)) { gap({ file }, 'unsupported-php-file'); return }
    let nodes, qualify
    try {
      if (component) {
        // Isolate script sections. Never interpret HTML markup or examples as calls.
        const clean = source.replace(/<!--[\s\S]*?(?:-->|$)/g, match => match.replace(/[^\n]/g, ' '))
        const blocks = [...clean.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)]
        if (!blocks.length || blocks.length > 4) throw new Error()
        const groups = blocks.map(match => {
          const line = clean.slice(0, match.index + match[0].indexOf('>') + 1).split('\n').length
          return lex('\n'.repeat(line - 1) + match[2], false)
        })
        for (const group of groups) jsFile(group, file, record(clients, 'clients'), gap)
        parsed++
        return
      }
      nodes = lex(source, php)
      if (php) qualify = phpContext(nodes)
    } catch {
      gap({ file }, 'unsupported-syntax-or-token-limit')
      return
    }
    parsed++
    if (!php) { jsFile(nodes, file, record(clients, 'clients'), gap); return }
    if (/(?:^|\/)routes\/[^/]+\.php$/i.test(file)) {
      const base = /\/api\.php$/i.test(file) ? opts.apiPrefix : '/'
      routeFile(nodes, file, qualify, base, record(routes, 'routes'), gap)
    }
    phpClasses(nodes, file, qualify, (type, declaration) => {
      if (classes.size >= 10000 || methods + declaration.methods.size > 30000) {
        reached.add('classes-or-methods')
        return
      }
      methods += declaration.methods.size
      classes.set(type, classes.has(type) ? null : declaration)
    }, gap)
  })
  const segments = routes.map(route => pieces(route.path)), linked = new Set()
  const focused = opts.path && pieces(opts.path)
  const traces = [], otherRoutes = []
  let records = 0, bytes = 0
  const append = (bucket, row) => {
    if (records >= opts.limit) { reached.add('limit'); return }
    const size = Buffer.byteLength(JSON.stringify(row))
    if (bytes + size > 1024 * 1024) { reached.add('report-bytes'); return }
    bucket.push(row)
    records++
    bytes += size
  }
  const summary = { parsed, routes: routes.length, clients: clients.length, methods, gaps: gapCount,
    selectedClients: 0, selectedUnlinkedRoutes: 0 }
  let comparisons = 0
  for (const client of clients) {
    const path = client.path && pieces(client.path)
    if (opts.method && opts.method !== client.method || focused && path && !matchingPath(path, focused)) continue
    if (comparisons + routes.length > 4_000_000) { reached.add('comparisons'); break }
    comparisons += routes.length
    const possible = [], allowed = []
    for (const [i, route] of routes.entries()) {
      if (path ? !matchingPath(segments[i], path) : route.name !== client.name) continue
      possible.push(route)
      if (route.method === client.method) {
        linked.add(route)
        allowed.push(route)
      }
    }
    if (focused && !path && !possible.some(r => matchingPath(pieces(r.path), focused))) continue
    summary.selectedClients++
    if (records >= opts.limit) { reached.add('limit'); continue }
    const candidates = allowed.length ? allowed : possible
    const trace = { client, routeCount: candidates.length, routes: candidates.slice(0, 8) }
    if (!allowed.length) trace.state = possible.length ? 'method-mismatch' : 'unmatched'
    else if (allowed.length > 1) trace.state = 'ambiguous'
    else Object.assign(trace, traceAction(allowed[0], classes, client))
    append(traces, trace)
  }
  for (const [i, route] of routes.entries()) {
    if (linked.has(route) || opts.method && opts.method !== route.method ||
        focused && !matchingPath(segments[i], focused)) continue
    summary.selectedUnlinkedRoutes++
    if (records >= opts.limit) { reached.add('limit'); continue }
    append(otherRoutes, { route, ...traceAction(route, classes) })
  }
  return {
    layer: 'source', revision: scan.revision, scanned: scan.scanned, skipped: scan.skipped,
    reached: [...scan.reached, ...reached], options: opts, summary, traces, otherRoutes, gaps,
    limits: [
      'Candidates only. Confirm active route registration, actual method, domain, prefixes and emitted payloads in an isolated application.',
      'The API prefix applies by convention to routes/api.php. Path placeholders may overlap. Up to eight route alternatives are shown per client.',
      'Differences apply to visible literal keys only. Other routes may have consumers outside this scan. Unknown, skipped or capped inputs can hide alternatives.'
    ]
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { console.log(JSON.stringify(bridge(...process.argv.slice(2)))) }
  catch (error) {
    console.log(JSON.stringify({ decision: 'pending', reason: error.message === usage ? usage : 'Check the project directory and source limits.' }))
    process.exitCode = 2
  }
}
