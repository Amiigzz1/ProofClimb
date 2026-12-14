// Internal subprocess entry. The adapter receives ordinary Node privileges. Only use reviewed, trusted fixtures.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { runLab } from './lab.mjs'

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { adapter, options } = JSON.parse(readFileSync(0, 'utf8'))
  const spec = (await import(adapter)).default
  const result = await runLab(spec, options)
  process.stdout.write(JSON.stringify(result))
}
