#!/usr/bin/env node
// Bounded discovery. Read only directory entries and small package.json files.
import { lstatSync, opendirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const manifests = new Map(Object.entries({
  'package.json': 'Node', 'deno.json': 'Deno', 'deno.jsonc': 'Deno',
  'pyproject.toml': 'Python', 'requirements.txt': 'Python', 'setup.py': 'Python',
  Pipfile: 'Python', 'go.mod': 'Go', 'Cargo.toml': 'Rust', Gemfile: 'Ruby',
  'composer.json': 'PHP', 'pom.xml': 'JVM', 'build.gradle': 'Gradle',
  'build.gradle.kts': 'Gradle', 'pubspec.yaml': 'Dart', 'Package.swift': 'Swift',
  'CMakeLists.txt': 'C/C++', 'mix.exs': 'Elixir',
}))
const locks = new Set([
  'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb',
  'npm-shrinkwrap.json', 'deno.lock', 'poetry.lock', 'uv.lock', 'Pipfile.lock',
  'go.sum', 'Cargo.lock', 'Gemfile.lock', 'composer.lock', 'pubspec.lock',
  'Package.resolved', 'packages.lock.json', 'mix.lock',
])
const workspaces = new Set([
  'pnpm-workspace.yaml', 'nx.json', 'lerna.json', 'turbo.json', 'go.work',
  'settings.gradle', 'settings.gradle.kts', 'rush.json',
])
const exclude = new Set([
  'node_modules', 'vendor', 'dist', 'build', 'out', 'target', 'coverage', 'obj',
  'venv', '__pycache__', 'generated', 'DerivedData', 'Pods', 'bin-debug',
  'secrets', 'credentials',
])
const hints = {
  tests: /(?:^|\/)(?:__tests__|tests?|specs?|e2e)\/|[._-](?:spec|test)\.|(?:^|\/)test_/i,
  ui: /(?:^|\/)(?:components?|pages?|views?|screens?|ui|frontend)\/|\.(?:tsx|jsx|vue|svelte|html)$/i,
  api: /(?:^|\/)(?:api|routes?|endpoints?|controllers?|handlers?|graphql|rpc)(?:[./_-]|$)/i,
  data: /(?:^|\/)(?:db|schema|database|migrations?|models?|prisma)(?:[./_-]|$)|\.sql$/i,
  policy: /(?:^|[./_-])(?:roles?|policy|policies|permissions?|authorization|authz|rbac|acl|guards?)(?:[./_-]|$)/i,
}
const relevantScript = /^(?:test|e2e|check|lint|build|verify|type[-:]?check|types|unit|integration)(?:[:_-][\w.-]+)*$/i

export function discover(root) {
  if (!lstatSync(root).isDirectory()) throw new Error('Invalid project root')
  const result = {
    manifests: [], lockfiles: [], workspaces: [], guidance: [], ci: [],
    areas: Object.fromEntries(Object.keys(hints).map(key => [key, []])),
    incomplete: false, warnings: [], skipped: { excluded: 0, links: 0 },
  }
  const warnings = new Set()
  function inspect(file) {
    const name = file.split('/').at(-1)
    const ecosystem = manifests.get(name) ?? (/\.(cs|fs|vb)proj$/i.test(name) ? '.NET' : null)
    if (ecosystem) {
      const entry = { file, ecosystem }
      result.manifests.push(entry)
      if (name === 'package.json') {
        try {
          const path = join(root, file)
          const stat = lstatSync(path)
          if (!stat.isFile() || stat.size > 512 * 1024) {
            warnings.add('Skipped oversized or non-regular package.json files.')
          } else {
            const pkg = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
            entry.scripts = Object.keys(pkg.scripts ?? {}).filter(k => k.length <= 80 && relevantScript.test(k)).sort()
            if (pkg.workspaces) result.workspaces.push(file)
          }
        } catch {
          warnings.add('Could not read or parse some package.json files.')
        }
      }
    }
    if (locks.has(name)) result.lockfiles.push(file)
    if (workspaces.has(name) || /\.slnx?$/i.test(name)) result.workspaces.push(file)
    if (/^(?:AGENTS\.md|CLAUDE\.md|CONTRIBUTING\.md|README\.md|Makefile|Justfile|Taskfile\.ya?ml)$/i.test(name)) {
      result.guidance.push(file)
    }
    if (/(?:^|\/)(?:\.github\/workflows\/[^/]+\.ya?ml|\.gitlab-ci\.ya?ml|\.circleci\/config\.ya?ml|Jenkinsfile|azure-pipelines\.ya?ml)$/i.test(file)) {
      result.ci.push(file)
    }
    for (const [area, pattern] of Object.entries(hints)) {
      if (!pattern.test(file)) continue
      if (result.areas[area].length < 8) result.areas[area].push(file)
      else warnings.add('Area hints are sampled at eight paths per category.')
    }
  }

  // Breadth first so nearby manifests survive even if a subtree is huge.
  const queue = ['']
  let remaining = 15000
  for (const dir of queue) {
    const entries = []
    try {
      // Some Node versions report Windows junctions as directories in Dirent.
      const folder = join(root, dir)
      if (!lstatSync(folder).isDirectory()) {
        if (!dir) throw new Error('Invalid project root')
        result.skipped.links++
        continue
      }
      const handle = opendirSync(folder)
      try {
        let entry
        while (remaining > 0 && (entry = handle.readSync())) {
          remaining--
          entries.push(entry)
        }
      } finally {
        handle.closeSync()
      }
    } catch {
      if (!dir) throw new Error('Unreadable root')
      warnings.add('Some directories were unreadable.')
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      const name = entry.name
      const file = dir ? dir + '/' + name : name
      if (entry.isSymbolicLink()) {
        result.skipped.links++
      } else if ((name.startsWith('.') && !['.github', '.circleci', '.gitlab-ci.yml', '.gitlab-ci.yaml'].includes(name)) ||
        /(?:^|[._-])(?:credentials?|secrets?|tokens?|private|passwords?|key|pem|pfx)(?:[._-]|$)/i.test(name)) {
        result.skipped.excluded++
      } else if (entry.isDirectory()) {
        if (exclude.has(name)) result.skipped.excluded++
        else if (file.split('/').length > 8 || queue.length >= 1500) warnings.add('Directory or depth limit reached.')
        else queue.push(file)
      } else if (entry.isFile()) inspect(file)
    }
    if (!remaining) {
      warnings.add('Entry limit reached.')
      break
    }
  }
  if (result.skipped.links) warnings.add('Skipped symbolic links and junctions.')
  result.warnings = [...warnings]
  result.incomplete = warnings.size > 0
  return result
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const root = resolve(process.argv[2] ?? '.')
    if (process.argv.length > 3) throw new Error('Invalid arguments')
    console.log(JSON.stringify(discover(root), null, 2))
  } catch {
    console.error('Usage: node map.mjs [project-root] (readable directory, no symlink root)')
    process.exitCode = 2
  }
}
