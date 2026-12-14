// Produce one deliberate fault in a disposable copy of a trusted self-contained module.
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export function replaceSource(source, from, to, exportName = 'default') {
  let build
  return async () => {
    if (!build) {
      const stat = lstatSync(source)
      if (!stat.isFile() || stat.size > 512 * 1024 || !from || typeof from !== 'string' ||
          typeof to !== 'string' || from === to) throw new Error('Invalid mutation')
      const original = readFileSync(source, 'utf8')
      const index = original.indexOf(from)
      if (index < 0 || original.indexOf(from, index + 1) >= 0) throw new Error('Select exactly one source location')
      const altered = original.slice(0, index) + to + original.slice(index + from.length)
      const dir = mkdtempSync(join(tmpdir(), 'hc-mutant-'))
      try {
        const path = join(dir, 'fixture.mjs')
        writeFileSync(path, altered, { flag: 'wx', mode: 0o600 })
        build = (await import(pathToFileURL(path).href))[exportName]
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
    return build()
  }
}
