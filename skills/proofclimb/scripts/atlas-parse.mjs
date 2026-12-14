// Emit locations and identifiers only. Don't resolve packages from the project.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { lstatSync, realpathSync } from 'node:fs'
import { basename, isAbsolute, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { references, exclude, sensitive, generated } from './research.mjs'

export const isScript = file => /\.[cm]?[jt]sx?$/i.test(file)
export const isPython = file => /\.py$/i.test(file)
const pythonDir = fileURLToPath(new URL('.', import.meta.url))
const pythonFile = fileURLToPath(new URL('./atlas_python.py', import.meta.url))

export function compiler(root, path) {
  if (!path) return null
  const real = realpathSync.native(path)
  const rel = relative(root, real)
  if (!isAbsolute(path) || basename(real) !== 'typescript.js' || !lstatSync(path).isFile() ||
      !(isAbsolute(rel) || rel.startsWith('..' + sep))) {
    throw new Error('Choose a trusted absolute path to typescript.js outside the checkout')
  }
  const ts = createRequire(import.meta.url)(real)
  if (typeof ts.createSourceFile !== 'function' || !ts.version) throw new Error('Expected the TypeScript compiler API')
  return ts
}

export function pythonBatch(entries) {
  const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3',
    ['-I', '-S', '-B', pythonFile], {
      cwd: pythonDir, input: JSON.stringify(entries), encoding: 'utf8', windowsHide: true,
      timeout: 15000, maxBuffer: 16 * 1024 * 1024
    })
  if (result.status !== 0) return null
  try { return JSON.parse(result.stdout) } catch { return null }
}

function output(budget) {
  const symbols = [], refs = []
  const data = { symbols, refs }
  function add(list, kind, name, line, extra = {}) {
    if (!name) return
    if (symbols.length + refs.length >= budget) {
      data.truncated = true
      return
    }
    list.push({ kind, name, line, ...extra })
  }
  return { data, symbol: (...args) => add(symbols, ...args), ref: (...args) => add(refs, ...args) }
}

function typescript(ts, file, source, budget) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false)
  if (tree.parseDiagnostics.length) return null
  const { data, symbol, ref } = output(budget)
  const line = node => tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1
  function dotted(node) {
    if (ts.isIdentifier(node)) return node.text
    if (node.kind === ts.SyntaxKind.ThisKeyword) return 'this'
    if (ts.isPropertyAccessExpression(node)) {
      const parent = dotted(node.expression)
      if (parent) return parent + '.' + node.name.text
    }
  }
  const bindings = new Map()
  for (const node of tree.statements) {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue
    const module = node.moduleSpecifier.text
    const { name, namedBindings: named } = node.importClause ?? {}
    if (name) bindings.set(name.text, { module, member: 'default' })
    if (named && ts.isNamespaceImport(named)) bindings.set(named.name.text, { module, member: '' })
    if (named && ts.isNamedImports(named)) {
      for (const item of named.elements) {
        bindings.set(item.name.text, { module, member: (item.propertyName ?? item.name).text })
      }
    }
  }
  function visit(node, scope = '') {
    const context = scope ? { scope } : {}
    const typed = ts.isClassDeclaration(node) ? 'class' : ts.isInterfaceDeclaration(node) ? 'interface'
      : ts.isTypeAliasDeclaration(node) ? 'type' : ts.isEnumDeclaration(node) ? 'enum'
      : ts.isMethodDeclaration(node) ? 'method' : ts.isFunctionDeclaration(node) ? 'function'
      : ts.isVariableDeclaration(node) && node.initializer &&
        (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)) ? 'function' : null
    if (typed && node.name && ts.isIdentifier(node.name)) {
      scope = scope ? scope + '.' + node.name.text : node.name.text
      symbol(typed, scope, line(node.name), context)
    }
    function invoke(kind, expr) {
      const name = dotted(expr)
      if (!name) {
        data.dynamic = (data.dynamic ?? 0) + 1
        return
      }
      const [base, ...suffix] = name.split('.')
      const link = bindings.get(base)
      if (link) {
        const member = [link.member, ...suffix].filter(Boolean).join('.')
        ref(kind, name, line(expr), { ...context, module: link.module, member })
      } else ref(kind, name, line(expr), context)
    }
    if (ts.isHeritageClause(node)) {
      for (const type of node.types) invoke(node.token === ts.SyntaxKind.ExtendsKeyword ? 'extends' : 'implements', type.expression)
    }
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const spec = node.moduleSpecifier
      if (spec && ts.isStringLiteral(spec)) ref('imports', spec.text, line(spec), { module: spec.text })
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === 'require')) {
        const spec = node.arguments?.[0]
        if (spec && ts.isStringLiteral(spec)) ref('imports', spec.text, line(spec), { ...context, module: spec.text })
        else data.dynamic = (data.dynamic ?? 0) + 1
      } else invoke('calls', node.expression)
    }
    ts.forEachChild(node, child => visit(child, scope))
  }
  visit(tree)
  return data
}

// Always label fallback locations. Quoted text and comments do not define symbols.
const parts = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|\x60(?:\\[\s\S]|[^\x60\\])*(?:\x60|$)|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'/g
const pyParts = /#[^\n]*|"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'/g
const controls = new Set(['if', 'for', 'while', 'catch', 'switch', 'return', 'function', 'require', 'import', 'def'])
function lexical(file, source, budget) {
  const { data, symbol, ref } = output(budget)
  const python = isPython(file), php = /\.php$/i.test(file)
  if (!isScript(file) && !python && !php) return { parser: 'path-only', ...data }
  const clean = source.replace(python ? pyParts : parts, value => value.replace(/[^\n]/g, ' '))
  const classes = []
  references(file, source, ({ line, name }) => ref(php ? 'references' : 'imports', name, line, { module: name }),
    name => { if (classes.length < budget) classes.push(name) })
  let n = 0, line = 0
  for (let code of clean.split('\n')) {
    line++
    if (php) code = code.split('#', 1)[0]
    for (const [, kind, name] of code.matchAll(/\b(class|trait|enum|interface|type|function|def)\s+([A-Za-z_$][\w$]*)/g)) {
      const key = php && ['class', 'interface', 'trait', 'enum'].includes(kind) ? classes[n++] : undefined
      symbol(kind === 'def' ? 'function' : kind, name, line, key ? { key } : {})
    }
    if (!php && !python) {
      for (const [, name] of code.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s+)?(?:\([^)]{0,2048}\)|\w+)\s*=>/g)) {
        symbol('function', name, line)
      }
    }
    for (const match of code.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) {
      const name = match[1]
      if (!controls.has(name) && !/\b(?:function|def|class)\s+$/.test(code.slice(Math.max(0, match.index - 40), match.index)))
        ref('calls', name, line)
    }
  }
  return { parser: 'lexical', ...data }
}

function safeName(name) {
  return typeof name === 'string' && name.length <= 360 && !sensitive.test(name) &&
    /^[\p{L}\p{N}_.$\\-]+$/u.test(name)
}
function safeModule(name, file) {
  if (!isScript(file)) return safeName(name)
  return typeof name === 'string' && name.length <= 300 && /^\.{1,2}\//.test(name) &&
    name.split('/').every(part => part === '.' || part === '..' ||
      (safeName(part) && !part.startsWith('.') && !exclude.test(part) && !generated.test(part)))
}

export function analyze(file, source, budget, ts, py) {
  let result, fallback
  if (isPython(file)) {
    if (py) result = { parser: 'python-ast', ...py }
    else fallback = 'Python AST unavailable or syntax unsupported'
  } else if (isScript(file) && ts) {
    let parsed
    try { parsed = typescript(ts, file, source, budget) } catch { parsed = null }
    if (parsed) result = { parser: 'typescript-ast', version: ts.version, ...parsed }
    else fallback = 'TypeScript AST could not parse this file'
  }
  result ??= lexical(file, source, budget)
  if (fallback) result.fallback = fallback
  const valid = row => {
    const ok = (!row.scope || safeName(row.scope)) && (!row.key || safeName(row.key)) &&
      (!row.member || row.member === '*' || safeName(row.member)) &&
      (row.module ? safeModule(row.module, file) : true) &&
      (row.module && row.name === row.module || safeName(row.name))
    if (!ok) result.filtered = (result.filtered ?? 0) + 1
    return ok
  }
  result.symbols = result.symbols.filter(valid)
  result.refs = result.refs.filter(valid)
  return result
}
