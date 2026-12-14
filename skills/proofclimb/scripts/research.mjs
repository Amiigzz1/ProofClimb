#!/usr/bin/env node
// Read a bounded set of regular files. Never load a project module or configuration.
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readSync } from 'node:fs'
import { join, posix, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const exclude = /^(?:node_modules|bower_components|vendor|deps|third[_-]party|dist|build|out|target|coverage|obj|venv|__pycache__|generated|__generated__|deriveddata|pods|cache|tmp|temp|logs|artifacts)$/i
const sensitive = /(?:^|[._ -])(?:env|dotenv|creds|credentials?|(?:client[_-]?)?secrets?|tokens?|private|passwords?|passwd|(?:api[_-]?|private[_-]?)?keys?|service[_-]?account|id_(?:rsa|dsa|ecdsa|ed25519)|pem|pfx|p12|keystore|certs?|certificates?|authinfo|kubeconfig)(?:[._ -]|$)/i
const generated = /(?:^|[._-])(?:min|bundle|generated|gen|lock|snapshot|snap|chunk|packed|pb)(?:[._-]|$)|^(?:package-lock|npm-shrinkwrap)\.json$/i
const textFile = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|pyi?|php|rb|go|rs|java|kts?|swift|dart|cs|fs|vb|[ch](?:pp|xx|c|h)?|m|mm|scala|exs?|lua|r|sh|ps1|sql|prisma|gql|graphql|proto|html?|css|scss|less|jsonc?|toml|ya?ml|xml|mdx?|rst|adoc|txt)$/i
const docs = /(?:^|\/)(?:docs?|documentation)\/|\.(?:mdx?|rst|adoc|txt)$/i
const tests = /(?:^|\/)(?:__tests__|[Tt]ests?|[Ss]pecs?|e2e)\/|(?:^|[./_-])(?:test|spec|e2e)s?[._-]|(?:Test|Spec)s?\./
const script = /\.[cm]?[jt]sx?$/i
const python = /\.py$/i
const php = /\.php$/i
const maxSize = 512 * 1024
const maxResults = 200

export { scan, docs, tests, references, localModules }
export { exclude, sensitive, generated, textFile }

function scan(root, visit, warn) {
  const skipped = { excluded: 0, links: 0, binary: 0, oversized: 0, unreadable: 0 }
  const scanned = { files: 0, bytes: 0 }
  let remaining = 15000
  let bytes = 32 * 1024 * 1024
  const queue = ['']
  for (const dir of queue) {
    const entries = []
    try {
      // Recheck before traversal. Windows junctions can look like ordinary directories.
      const folder = join(root, dir)
      if (!lstatSync(folder).isDirectory()) {
        if (!dir) throw new Error('Invalid project root')
        skipped.links++
        continue
      }
      const handle = opendirSync(folder)
      try {
        let entry
        while (remaining && (entry = handle.readSync())) {
          remaining--
          entries.push(entry)
        }
      } finally {
        handle.closeSync()
      }
    } catch {
      if (!dir) throw new Error('Unreadable root')
      skipped.unreadable++
      continue
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      const name = entry.name
      const file = dir ? dir + '/' + name : name
      if (entry.isSymbolicLink()) {
        skipped.links++
        continue
      }
      if (name.startsWith('.') || /[\\\x00-\x1f]/.test(name) || sensitive.test(name) ||
          exclude.test(name) || generated.test(name)) {
        skipped.excluded++
        continue
      }
      if (entry.isDirectory()) {
        if (queue.length >= 1500 || file.split('/').length > 12) warn('Directory or nesting limit reached.')
        else queue.push(file)
        continue
      }
      if (!entry.isFile() || !textFile.test(name)) {
        skipped.excluded++
        continue
      }
      const path = join(root, file)
      let data
      try {
        const stat = lstatSync(path)
        if (!stat.isFile() || stat.nlink !== 1) {
          skipped.links++
          continue
        }
        if (stat.size > maxSize) {
          skipped.oversized++
          continue
        }
        if (stat.size > bytes || scanned.files >= 4000) {
          warn('File or byte limit reached.')
          return { scanned, skipped }
        }
        bytes -= stat.size
        const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
        try {
          const actual = fstatSync(fd)
          if (!actual.isFile() || actual.ino !== stat.ino || actual.dev !== stat.dev ||
              actual.size !== stat.size || actual.nlink !== 1) throw new Error('File changed')
          data = Buffer.alloc(stat.size)
          let offset = 0
          while (offset < data.length) {
            const read = readSync(fd, data, offset, data.length - offset)
            if (!read) throw new Error('Short read')
            offset += read
          }
        } finally {
          closeSync(fd)
        }
      } catch {
        skipped.unreadable++
        continue
      }
      let source
      try {
        source = new TextDecoder('utf-8', { fatal: true }).decode(data).replace(/\r\n?/g, '\n')
      } catch {
        skipped.binary++
        continue
      }
      if (/[\x00-\x08\x0b\x0e-\x1f]/.test(source)) {
        skipped.binary++
        continue
      }
      if (/(?:@generated|auto[- ]generated|code generated .*do not edit)/i.test(source.slice(0, 300)) ||
          source.split('\n').some(line => line.length > 4096)) {
        skipped.excluded++
        continue
      }
      scanned.files++
      scanned.bytes += data.length
      visit(file, source, createHash('sha256').update(data).digest('hex'))
    }
    if (!remaining) {
      warn('Entry limit reached.')
      break
    }
  }
  return { scanned, skipped }
}

function classify(file, line, literal) {
  if (docs.test(file)) return 'doc'
  if (tests.test(file)) return 'test'
  const index = line.indexOf(literal)
  const before = line.slice(0, index)
  const after = line.slice(index + literal.length)
  if (!/[\w$]/.test(after[0] ?? '') &&
      (/\b(?:const|let|var|function|class|def|func|fn|interface|enum|type|struct|trait|module)\s+(?:[*&$]\s*)?$/.test(before) ||
       (/^\s*\$?$/.test(before) && /^\s*(?:=|:=)(?![=>])/.test(after)))) return 'definition'
  return 'use'
}

function find(root, literal, limit, warn) {
  const counts = { definition: 0, test: 0, use: 0, doc: 0 }
  const groups = { definition: [], test: [], use: [], doc: [] }
  const digests = new Map()
  const stats = scan(root, (file, source, hash) => {
    if (!source.includes(literal)) return
    digests.set(file, hash)
    source.split('\n').forEach((line, index) => {
      if (!line.includes(literal)) return
      const kind = classify(file, line, literal)
      if (counts[kind]++ < limit) groups[kind].push({ file, line: index + 1, kind })
    })
  }, warn)
  // Interleave evidence types so a long list of uses cannot crowd out the tests.
  const matches = []
  for (let i = 0; i < limit; i++) {
    for (const entries of Object.values(groups)) {
      if (entries[i] && matches.length < limit) matches.push(entries[i])
    }
  }
  if (Object.values(counts).reduce((a, b) => a + b) > limit) warn('Match limit reached.')
  const hashes = Object.fromEntries(matches.map(({ file }) => [file, digests.get(file)]))
  return { ...stats, matches, counts, hashes, limitations: ['Literal matches can include comments and strings. Kinds are inferred.'] }
}

// Mask common strings and comments while preserving offsets and line breaks.
// A NUL marks a quoted JS specifier. Original NUL bytes were rejected at input.
const jsParts = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|\x60(?:\\[\s\S]|[^\x60\\])*(?:\x60|$)|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'/g
const pyParts = /#[^\n]*|"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'/g
const phpParts = /(?:\/\/|#)[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g

function references(file, source, add, declare) {
  const parts = python.test(file) ? pyParts : php.test(file) ? phpParts : jsParts
  const paths = new Map()
  const masked = source.replace(parts, (value, offset) => {
    const blank = value.replace(/[^\n]/g, ' ')
    if (parts === jsParts && /^['"]\.{1,2}(?:\/[^\\\n]*)?['"]$/.test(value)) {
      paths.set(offset, value.slice(1, -1))
      return '\0' + blank.slice(1)
    }
    return blank
  })
  let offset = 0
  let line = 1
  function emit(index, name) {
    while (offset < index) if (masked[offset++] === '\n') line++
    add({ file, line, name })
  }
  if (parts === jsParts) {
    // Match the quoted path, even when a named import spans several lines.
    const imports = /\b(?:(?:from|import)\s*(\0)|(?:require|import)\s*\(\s*(\0)\s*\))/gd
    for (const match of masked.matchAll(imports)) {
      const index = (match.indices[1] ?? match.indices[2])[0]
      emit(index, paths.get(index))
    }
  } else if (parts === pyParts) {
    const imports = /^[ \t]*(?:from[ \t]+([\w.]+)[ \t]+)?import[ \t]+(?:\(([^)]{0,4096})\)|([^\n;]+))/gm
    for (const match of masked.matchAll(imports)) {
      const prefix = match[1] ?? ''
      if (prefix && !/^\.+$/.test(prefix)) emit(match.index, prefix)
      for (const piece of (match[2] ?? match[3]).split(',')) {
        const name = piece.trim().split(/\s+/)[0]
        if (!/^[\w.]+$/.test(name)) continue
        emit(match.index, prefix + (prefix && !prefix.endsWith('.') ? '.' : '') + name)
      }
    }
  } else {
    let namespace = ''
    const names = /\b(namespace|class|interface|trait|enum|use|extends|implements|new)\s+(\\?[\w\\]+)|(?<![\w\\])(\\?[\w\\]+)\s*::/gi
    for (const match of masked.matchAll(names)) {
      const keyword = match[1]?.toLowerCase()
      const name = (match[2] ?? match[3]).toLowerCase()
      if (keyword === 'namespace') {
        namespace = name + '\\'
        continue
      }
      const qualified = name.startsWith('\\') ? name.slice(1) : keyword === 'use' ? name : namespace + name
      if (['class', 'interface', 'trait', 'enum'].includes(keyword)) declare(qualified, file)
      else emit(match.index, qualified)
    }
  }
}

function localModules(file, name) {
  const dir = posix.dirname(file)
  if (script.test(file)) {
    const path = posix.join(dir, name)
    const rewrite = { '.js': ['.ts', '.tsx'], '.jsx': ['.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'] }
    const ext = posix.extname(path)
    if (rewrite[ext]) return [path, ...rewrite[ext].map(suffix => path.slice(0, -ext.length) + suffix)]
    const extensions = ['ts', 'tsx', 'js', 'jsx', 'mts', 'cts', 'mjs', 'cjs']
    return [path, ...[path, posix.join(path, 'index')].flatMap(base => extensions.map(e => base + '.' + e))]
  }
  const dots = name.match(/^\.+/)?.[0].length ?? 0
  const module = name.slice(dots).replaceAll('.', '/')
  const bases = dots ? [posix.join(dir, '../'.repeat(dots - 1), module)] : [module, 'src/' + module]
  return bases.flatMap(path => [path + '.py', posix.join(path, '__init__.py')])
}

function impact(root, target, depth, warn) {
  const files = new Map()
  const classes = new Map()
  const refs = []
  function declare(name, file) {
    if (classes.size >= 50000) {
      warn('PHP declaration limit reached.')
      return
    }
    if (classes.has(name) && classes.get(name) !== file) {
      warn('Ambiguous PHP class names omitted.')
      classes.set(name, null)
    } else classes.set(name, file)
  }
  const stats = scan(root, (file, source, hash) => {
    files.set(file, hash)
    if (!(script.test(file) || python.test(file) || php.test(file))) return
    references(file, source, ref => {
      if (refs.length < 50000) refs.push(ref)
      else warn('Module reference limit reached.')
    }, declare)
  }, warn)
  if (!files.has(target)) throw new Error('Unavailable target')
  if (!(script.test(target) || python.test(target) || php.test(target))) {
    warn('No dedicated resolver for the target language. Supplement with literal searches.')
  }
  const reverse = new Map()
  for (const { file, line, name } of refs) {
    const dependency = php.test(file) ? classes.get(name) : localModules(file, name).find(path => files.has(path))
    if (!dependency) {
      if (script.test(file)) warn('Some relative JavaScript or TypeScript paths were unresolved.')
      continue
    }
    if (!reverse.has(dependency)) reverse.set(dependency, new Map())
    const callers = reverse.get(dependency)
    if (!callers.has(file)) callers.set(file, line)
  }
  const visited = new Set([target])
  const queue = [{ file: target, depth: 0 }]
  const dependents = []
  for (const current of queue) {
    for (const [file, line] of reverse.get(current.file) ?? []) {
      if (visited.has(file)) continue
      if (current.depth >= depth || dependents.length >= maxResults) {
        warn('Dependent depth or result limit reached.')
        continue
      }
      visited.add(file)
      const kind = tests.test(file) ? 'test' : 'use'
      const edge = { file, line, via: current.file, depth: current.depth + 1, kind }
      dependents.push(edge)
      queue.push(edge)
    }
  }
  const hashes = Object.fromEntries([...visited].map(file => [file, files.get(file)]))
  return { ...stats, target, dependents, hashes, limitations: [
    'Candidate paths only. One shortest chain per file. Static relative JS/TS imports, Python imports and PHP class names.',
    'Aliases, custom resolution, generated or computed imports, runtime wiring and other languages may be missed.',
  ] }
}

export function research(mode, dir, value, count = mode === 'find' ? 40 : 3) {
  if (!['find', 'impact'].includes(mode) || typeof dir !== 'string' || !dir ||
      typeof value !== 'string' || !value.trim() || /[\0\r\n]/.test(value) ||
      !Number.isInteger(count) || count < 1 || count > (mode === 'find' ? maxResults : 8)) {
    throw new Error('Invalid research arguments')
  }
  const root = resolve(dir)
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) throw new Error('Invalid root')
  const warnings = new Set()
  const warn = message => warnings.add(message)
  let report
  if (mode === 'find') {
    report = find(root, value, count, warn)
  } else {
    const path = value.replaceAll('\\', '/')
    if (/^(?:\/|[a-z]:)/i.test(path) || path.split('/').includes('..')) throw new Error('Invalid file')
    report = impact(root, posix.normalize(path), count, warn)
  }
  if (report.skipped.links) warn('Links were skipped.')
  if (report.skipped.oversized) warn('Files over 512 KiB were skipped.')
  if (report.skipped.unreadable) warn('Some paths were unreadable or changed.')
  return { mode, ...report, incomplete: warnings.size > 0, warnings: [...warnings] }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [mode, dir, value, option, arg, ...extra] = process.argv.slice(2)
    if (extra.length || (option !== undefined &&
        (option !== (mode === 'find' ? '--limit' : '--depth') || !/^[1-9]\d*$/.test(arg)))) {
      throw new Error('Invalid option')
    }
    console.log(JSON.stringify(research(mode, dir, value, arg === undefined ? undefined : Number(arg)), null, 2))
  } catch {
    console.error('Usage: node research.mjs find ROOT LITERAL [--limit 1..200] | impact ROOT FILE [--depth 1..8]')
    console.error('Use a readable directory without a linked root and an available project-relative source file.')
    process.exitCode = 2
  }
}
