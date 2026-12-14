#!/usr/bin/env node
// Select local tools from evidence. Do not execute binaries or expose environment values.
import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, isAbsolute, join, posix, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { discover } from './map.mjs'

const commands = new Map(Object.entries({
  Node: ['node'], Deno: ['deno'], Python: ['python', 'python3'], Go: ['go'], Rust: ['cargo'],
  Ruby: ['ruby', 'bundle'], PHP: ['php', 'composer'], JVM: ['java', 'mvn'], Gradle: ['java', 'gradle'],
  Dart: ['dart', 'flutter'], Swift: ['swift'], 'C/C++': ['cmake'], Elixir: ['mix'], '.NET': ['dotnet']
}))
const managers = {
  'package-lock.json': 'npm', 'npm-shrinkwrap.json': 'npm', 'pnpm-lock.yaml': 'pnpm',
  'bun.lock': 'bun', 'bun.lockb': 'bun', 'yarn.lock': 'yarn',
  'uv.lock': 'uv', 'poetry.lock': 'poetry', 'Pipfile.lock': 'pipenv'
}
function available(name, envPath) {
  const suffixes = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', '.com'] : ['']
  return envPath.split(delimiter).filter(isAbsolute).some(dir => suffixes.some(suffix => {
    try {
      const file = join(dir, name + suffix)
      accessSync(file, constants.X_OK)
      return statSync(file).isFile()
    } catch { return false }
  }))
}

function nearestLocks(scope, files, ecosystem) {
  if (!['Node', 'Python'].includes(ecosystem)) return []
  const match = ecosystem === 'Node' ? ['npm', 'pnpm', 'yarn', 'bun'] : ['poetry', 'uv', 'pipenv']
  for (;;) {
    const locks = files.filter(f => posix.dirname(f) === scope && match.includes(managers[posix.basename(f)]))
    if (locks.length || scope === '.') return locks
    scope = posix.dirname(scope)
  }
}

export function inventory(root, envPath = process.env.PATH ?? '') {
  const map = discover(root)
  const requested = new Set(['git', 'rg', 'node'])
  const workspaces = map.manifests.map(({ file, ecosystem, scripts }) => {
    const directory = posix.dirname(file)
    const locks = nearestLocks(directory, map.lockfiles, ecosystem)
    const options = [...new Set(locks.map(f => managers[posix.basename(f)]))]
    const tools = [...(commands.get(ecosystem) ?? []), ...options]
    for (const name of tools) requested.add(name)
    const manager = options.length === 1 ? options[0] : null
    return {
      file, directory, ecosystem, tools, locks, manager,
      ...(options.length > 1 ? { warning: 'Conflicting lockfiles. Resolve with project guidance and CI.' } : {}),
      ...(scripts ? { scripts } : {})
    }
  })
  const tools = Object.fromEntries([...requested].sort().map(name => [name, available(name, envPath)]))
  return { workspaces, tools, guidance: map.guidance, ci: map.ci, areas: map.areas,
    incomplete: map.incomplete, warnings: map.warnings,
    note: 'Presence on PATH only. Inspect the actual scripts, wrappers, versions and CI before use.' }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length > 3) throw new Error('Usage: node tools.mjs [ROOT]')
    console.log(JSON.stringify(inventory(resolve(process.argv[2] ?? '.')), null, 2))
  } catch (err) {
    console.error(err.message)
    process.exitCode = 2
  }
}
