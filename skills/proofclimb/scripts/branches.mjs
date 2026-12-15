// Lexical hypotheses only. Never load source, resolve imports or evaluate literals.
const pairs = new Map([['(', ')'], ['[', ']'], ['{', '}']])
const member = new Set(['.', '?.', '->', '?->'])
const compare = new Set(['==', '===', '!=', '!==', '>', '<', '>=', '<=', '+', '-', '*', '/', '%'])
const assign = new Set(['=', '++', '--', '+=', '-=', '*=', '/=', '%=', '.=', '||=', '&&=', '??=', '|=', '&=', '^='])
const mutate = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill',
  'copyWithin', 'add', 'set', 'delete', 'clear'])
const identifier = v => typeof v === 'string' && /^[A-Za-z_]\w{0,79}$/.test(v)
const variable = v => typeof v === 'string' && /^\$?[A-Za-z_]\w{0,79}$/.test(v)
const sensitive = /secret|password|passwd|credential|token|api_?key|private_?key|bearer/i
const word = (v, php) => php ? v?.toLowerCase() : v
const syntax = 'Skipped source with unsupported or unbalanced syntax'
const budget = 'Skipped source exceeding the branch scan budget'
const uncertain = 'Skipped an ambiguous or unsupported action condition'
const truncated = 'Branch evidence truncated at the output limit'

// Keep matching delimiters together. Literals have no keyword or operator value.
// Interpolations are balanced recursively and discarded with the template.
function lex(source, php) {
  const pattern = /\s+|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|[A-Za-z_$][\w$]*|\d+(?:\.\d+)?\w*|\.\.\.|\?->|->|\?\.|=>|===?|!==?|>=|<=|\+\+|--|(?:\|\||&&|\?\?|[.+*/%|&^-])=?|./gy
  let line = 1, count = 0
  function literal(q, depth) {
    const start = pattern.lastIndex
    let bracket = false, simple = q !== '/' && q !== '\x60'
    while (pattern.lastIndex < source.length) {
      const c = source[pattern.lastIndex++]
      if (c === '\\') {
        simple = false
        if (source[pattern.lastIndex++] === '\n') line++
      } else if (c === q && !bracket) {
        if (simple && pattern.lastIndex - start <= 129) return source.slice(start, pattern.lastIndex - 1)
        return
      } else if (c === '\n') {
        if (!php && q !== '\x60') throw syntax
        line++
      } else if (q === '/' && c === '[') bracket = true
      else if (q === '/' && c === ']') bracket = false
      else if (c === '$' && php && q === '"') {
        if (source[pattern.lastIndex - 2] === '{' || source[pattern.lastIndex] === '{') throw syntax
        simple = false
      }
      else if (q === '\x60' && !php && c === '$' && source[pattern.lastIndex] === '{') {
        pattern.lastIndex++
        group('}', depth + 1)
      }
    }
    throw syntax
  }
  function group(close, depth) {
    if (depth > 64) throw budget
    const nodes = []
    while (pattern.lastIndex < source.length) {
      const match = pattern.exec(source)
      if (!match) throw syntax
      const v = match[0]
      if (/^\s|^\/[/*]/.test(v)) {
        if (v.startsWith('/*') && (!v.endsWith('*/') || v.length < 4)) throw syntax
        if (php && v.startsWith('//') && v.includes('?>')) throw syntax
        line += v.match(/\n/g)?.length ?? 0
        continue
      }
      if (v === '#' && ((php && source[pattern.lastIndex] !== '[') || (match.index === 0 && source[1] === '!'))) {
        const end = source.indexOf('\n', pattern.lastIndex)
        if (php && source.slice(pattern.lastIndex, end < 0 ? undefined : end).includes('?>')) throw syntax
        pattern.lastIndex = end < 0 ? source.length : end
        continue
      }
      if (++count > 100000) throw budget
      if (v === close) return nodes
      if ([')', ']', '}'].includes(v)) throw syntax
      if (php && ((v === '<' && (source.startsWith('<<', pattern.lastIndex) || source[pattern.lastIndex] === '?')) ||
          (v === '?' && source[pattern.lastIndex] === '>'))) throw syntax
      const node = { v, line }
      const prev = nodes.at(-1)?.v
      const regex = !php && (v === '/' || v === '/=') &&
        (!nodes.length || assign.has(prev) || compare.has(prev) ||
          ['return', 'throw', 'yield', 'case', '=>', '!', ':', ',', ';', '?', '||', '&&', '??', '{',
            'void', 'typeof', 'delete', 'await', 'in', 'of', 'instanceof', 'else', 'do'].includes(prev) ||
          (prev === '(' && ['if', 'for', 'while'].includes(nodes.at(-2)?.v)))
      if (pairs.has(v)) node.children = group(pairs.get(v), depth + 1)
      else if (regex || ["'", '"', '\x60'].includes(v)) {
        node.v = ''
        node.s = literal(regex ? '/' : v, depth)
      }
      node.end = line
      nodes.push(node)
    }
    if (close) throw syntax
    return nodes
  }
  return group(null, 0)
}

function split(nodes, separator) {
  const parts = []
  let start = 0
  for (let i = 0; i <= nodes.length; i++) {
    if (i < nodes.length && !separator(nodes[i].v)) continue
    parts.push(nodes.slice(start, i))
    start = i + 1
  }
  return parts
}

function keys(nodes, at) {
  const object = nodes[at]
  if (object?.v !== '{') return
  const next = nodes[at + 1]
  if (next && ![';', ',', 'as', 'satisfies'].includes(next.v) &&
      (next.line === object.end || member.has(next.v) || ['(', '['].includes(next.v))) return
  const names = new Set()
  const parts = split(object.children, v => v === ',')
  if (!parts.at(-1).length) parts.pop()
  for (const part of parts) {
    const key = part[0]?.s ?? part[0]?.v
    if (!key || key === '__proto__' || names.has(key) ||
        (!part[0].s && !identifier(key)) || part[1]?.v !== ':' || part.length < 3) return
    names.add(key)
  }
  return names
}

const unwrap = nodes => nodes.length === 1 && nodes[0].v === '(' ? unwrap(nodes[0].children) : nodes
function property(nodes, i) {
  if (member.has(nodes[i]?.v) && identifier(nodes[i + 1]?.v)) return nodes[i + 1].v
  if (nodes[i]?.v === '[' && nodes[i].children.length === 1) return nodes[i].children[0].s
}
function selector(nodes, php) {
  nodes = unwrap(nodes)
  const name = nodes[0]?.v
  if (!variable(name) || (php && name[0] !== '$') || ['true', 'false', 'null'].includes(name)) return
  if (nodes.length === 1) return name
  const key = property(nodes, 1)
  if (identifier(key) && nodes.length === (nodes[1]?.v === '[' ? 2 : 3)) return name + '.' + key
}

function condition(nodes, php, dict, wanted, warn) {
  nodes = unwrap(nodes)
  if (!php && nodes[0]?.v === 'Object' && nodes[1]?.v === '.' && nodes[2]?.v === 'hasOwn') {
    const args = nodes[3]?.children
    const keys = args && dict.get(args[0]?.v)
    if (!keys || dict.get('Object') !== undefined || nodes.length !== 4 || nodes[3].v !== '(' ||
        args[1]?.v !== ',' || !selector(args.slice(2), php))
      return warn('Skipped an unresolved or dynamic action dictionary')
    return [...wanted].filter(action => keys.has(action))
  }
  const found = new Set()
  let subject, invalid = false
  function visit(term) {
    term = unwrap(term)
    const parts = split(term, v => v === '||' || (php && word(v, php) === 'or'))
    if (parts.length > 1) return parts.forEach(visit)
    const index = term.findIndex(t => ['===', '=='].includes(t.v))
    if (index < 1) { invalid = true; return }
    const reverse = index === 1 && term[0].s !== undefined
    const literal = reverse ? term[0].s : term[index + 1]?.s
    const owner = selector(reverse ? term.slice(index + 1) : term.slice(0, index), php)
    if (!owner || (!reverse && term.length !== index + 2) || literal === undefined ||
        (subject && owner !== subject)) invalid = true
    subject = owner
    if (wanted.has(literal)) found.add(literal)
  }
  visit(nodes)
  if (invalid) {
    const mentionsAction = t => wanted.has(t.s) || t.children?.some(mentionsAction)
    if (found.size || nodes.some(mentionsAction)) warn(uncertain)
    return
  }
  return [...found]
}

// A one-line unbraced statement ends at its terminator or a conservative ASI
// boundary. Do not include an adjacent branch in the same action's evidence.
function statement(nodes, start, php, warn) {
  const head = nodes[start]
  if (head?.v === '{') return head.children
  if (!head || ['if', 'for', 'while', 'switch', 'try', ':'].includes(word(head.v, php)))
    return warn('Skipped a complex unbraced branch')
  for (let i = start; i < nodes.length; i++) {
    if (i - start > 1024) return warn(truncated)
    const prev = nodes[i - 1]
    if ((!member.has(prev?.v) && [';', 'else', 'elseif', 'case', 'default'].includes(word(nodes[i].v, php))) ||
        (!php && i > start && nodes[i].line > nodes[i - 1].end && !member.has(nodes[i].v) &&
          (!assign.has(prev.v) || ['++', '--'].includes(prev.v)) && !compare.has(prev.v))) return nodes.slice(start, i)
  }
  return nodes.slice(start)
}

function cases(nodes, php, wanted, warn, emit) {
  let pending = [], start = 0
  for (let i = 0; i <= nodes.length; i++) {
    const keyword = word(nodes[i]?.v, php)
    if (i < nodes.length && (member.has(nodes[i - 1]?.v) || !['case', 'default'].includes(keyword))) continue
    if (i > start && pending.length) {
      const body = nodes.slice(start, i)
      const block = body.length === 1 && body[0].v === '{' ? body[0].children : body
      if (i < nodes.length && !block.some(t => ['return', 'break', 'throw', 'continue'].includes(word(t.v, php))))
        warn('Switch fallthrough may leave branch evidence incomplete')
      emit(pending, body)
      pending = []
    }
    if (i === nodes.length) break
    if (keyword === 'default') {
      start = i + 2
    } else if (nodes[i + 1]?.s !== undefined && nodes[i + 2]?.v === ':') {
      const action = nodes[i + 1].s
      if (wanted.has(action)) pending.push({ action, line: nodes[i].line })
      start = i + 3
    } else {
      pending = []
      start = i + 1
      warn('Skipped a nonliteral switch case')
    }
  }
  if (pending.length) emit(pending, [])
}

// Use small comparisons and offsets as sequence-length hints. Exclude assigned
// values and unary signs such as the -1 in an array lookup.
function smallBound(nodes, i) {
  const value = nodes[i].v
  if (!/^[1-9]\d?$/.test(value) || Number(value) > 64) return false
  const left = nodes[i - 2]?.v, right = nodes[i + 2]?.v
  const operand = v => v === '(' || v === '[' || (variable(v) && !sensitive.test(v) &&
    !['return', 'throw', 'yield', 'case'].includes(v))
  if (compare.has(nodes[i - 1]?.v) && operand(left)) return true
  return ['==', '===', '!=', '!==', '>', '<', '>=', '<='].includes(nodes[i + 1]?.v) && operand(right)
}

// Keep the first field of a path (including writes through indexing). Reading a
// subscript or the argument of a mutator is a separate access, visited below.
function relations(body, php, warn, spend) {
  const reads = new Set(), writes = new Set(), bounds = new Set()
  function add(set, value) {
    if (set.size < 48) set.add(value)
    else if (!set.has(value)) warn(truncated)
  }
  function visit(nodes, caller) {
    spend(nodes.length)
    for (let i = 0; i < nodes.length; i++) {
      const v = nodes[i].v, prev = nodes[i - 1]?.v
      if (nodes[i].children) visit(nodes[i].children, v === '(' ? prev : null)
      if (smallBound(nodes, i)) add(bounds, Number(v))
      if (!variable(v) || member.has(prev) || (php && !v.startsWith('$'))) continue
      const key = property(nodes, i + 1)
      if (!identifier(key) || sensitive.test(key)) {
        if (nodes[i + 1]?.v === '[' && assign.has(nodes[i + 2]?.v)) warn('Skipped a dynamic or restricted field write')
        continue
      }
      const end = i + (nodes[i + 1].v === '[' ? 2 : 3)
      if (nodes[end]?.v === '(') continue
      let j = end, method
      while (j < nodes.length) {
        if (nodes[j].v === '[') j++
        else if (member.has(nodes[j].v) && identifier(nodes[j + 1]?.v)) {
          method = nodes[j + 1].v
          j += 2
        } else break
      }
      const op = nodes[j]?.v
      const mutator = php && !i && /^(?:array_(?:push|pop|shift|unshift|splice)|unset|sort|rsort)$/i.test(caller)
      if (assign.has(op) || ['++', '--', 'delete'].includes(prev) || mutator ||
          (op === '(' && mutate.has(method))) add(writes, key)
      if (op !== '=' || j !== end) add(reads, key)
    }
  }
  visit(body)
  return { reads: [...reads].sort(), writes: [...writes].sort(), bounds: [...bounds].sort((a, b) => a - b) }
}

export function branches(file, text, actions) {
  const entries = [], warnings = new Set()
  const warn = message => { warnings.add(message) }
  const skip = message => ({ entries: [], warnings: [message] })
  const php = /\.php$/i.test(file)
  if (!php && !/\.[cm]?[jt]s$/i.test(file)) return skip('Unsupported branch source language')
  if (typeof text !== 'string' || text.length > 1048576 || Buffer.byteLength(text) > 1048576) return skip(budget)
  if (!Array.isArray(actions) || actions.length < 2 || actions.length > 128 ||
      actions.some(a => typeof a !== 'string' || !a.length || a.length > 128)) return skip('Invalid action vocabulary')
  const wanted = new Set(actions), seen = new Set()
  let remaining = 300000
  function spend(n) {
    remaining -= n
    if (remaining < 0) throw budget
  }
  function emit(labels, body) {
    if (!labels.length || !body) return
    if (entries.length >= 512) return warn(truncated)
    const fields = relations(body, php, warn, spend)
    for (const label of labels) {
      if (entries.length >= 512) return warn(truncated)
      if (seen.has(label.action)) warn('Multiple source branches match the same action')
      seen.add(label.action)
      entries.push({ ...label, ...fields })
    }
  }
  function walk(nodes, parent, params = []) {
    const local = new Map()
    const dict = { get: name => local.has(name) ? local.get(name) : parent?.get(name) }
    // Do not resolve a dictionary through a shadowing parameter or through
    // the uninitialized part of a block-local declaration.
    if (!php) {
      function shadow(items) {
        for (const { v, children } of items) {
          if (identifier(v)) local.set(v, null)
          if (children) shadow(children)
        }
      }
      shadow(params)
      for (let i = 0; i < nodes.length; i++) {
        if (['const', 'let', 'var', 'function', 'class'].includes(nodes[i].v) && identifier(nodes[i + 1]?.v))
          local.set(nodes[i + 1].v, null)
      }
    }
    for (let i = 0; i < nodes.length; i++) {
      const { v, line, children } = nodes[i]
      if (children) {
        let bindings
        if (!php && v === '{') {
          let prev = nodes[i - 1]
          // A simple TypeScript return annotation may separate parameters and body.
          for (let j = i - 2; j >= 1 && i - j <= 12; j--) {
            if (nodes[j].v === ':' && nodes[j - 1].v === '(') { prev = nodes[j - 1]; break }
            if (!identifier(nodes[j].v) && nodes[j].v !== '.') break
          }
          if (prev?.v === '=>' && i >= 2) bindings = nodes[i - 2].children ?? [nodes[i - 2]]
          else if (prev?.v === '(' && !['if', 'switch', 'for', 'while', 'with'].includes(nodes[i - 2]?.v))
            bindings = prev.children
        }
        walk(children, dict, bindings)
      }
      if (!php && ['const', 'let', 'var'].includes(v) && identifier(nodes[i + 1]?.v)) {
        const name = nodes[i + 1].v
        let j = i + 2
        if (nodes[j]?.v === ':') {
          while (j < nodes.length && j - i < 32 && !['=', ';'].includes(nodes[j].v)) j++
        }
        local.set(name, (v === 'const' && nodes[j]?.v === '=' && keys(nodes, j + 1)) || null)
      }
      if (!php && identifier(v) && (nodes[i + 1]?.v === '.' || nodes[i + 1]?.v === '[')) {
        const next = nodes[i + 1].v === '.' ? i + 3 : i + 2
        if ((nodes[i - 1]?.v === 'delete' || assign.has(nodes[next]?.v)) && dict.get(v)) {
          local.set(v, null)
          warn('Skipped a modified action dictionary')
        }
      }
      const keyword = word(v, php)
      if (!['if', 'switch', 'elseif'].includes(keyword) || member.has(nodes[i - 1]?.v) || nodes[i + 1]?.v !== '(') continue
      const test = nodes[i + 1].children
      if (keyword === 'switch') {
        if (!selector(test, php) || nodes[i + 2]?.v !== '{') warn('Skipped a dynamic or unsupported switch')
        else cases(nodes[i + 2].children, php, wanted, warn, emit)
      } else {
        // Keep explicit member guards with the action they gate. Skip arbitrary predicates
        // and top-level disjunctions with a different selector.
        const [head, ...guards] = split(test, op => op === '&&')
        const guarded = guards.length && guards.every(term => {
          const left = selector(term.slice(0, -2), php)
          return left?.includes('.') && ['==', '===', '!=', '!=='].includes(term.at(-2)?.v) &&
            ['null', 'true', 'false'].includes(word(term.at(-1)?.v, php))
        })
        const names = condition(guarded ? head : test, php, dict, wanted, warn)
        if (names?.length) {
          const body = statement(nodes, i + 2, php, warn)
          const source = guarded && body ? [{ v: '(', children: test }, ...body] : body
          emit(names.map(action => ({ action, line })), source)
        }
      }
    }
  }
  try {
    let source = text.replace(/\r\n?|\u2028|\u2029/g, '\n')
    if (php) source = source.replace(/^(\s*)<\?php\b/i, '$1').replace(/\?>(\s*)$/, '$1')
    walk(lex(source, php))
    return { entries, warnings: [...warnings] }
  } catch (error) {
    if (error !== budget && error !== syntax) throw error
    return skip(error)
  }
}
