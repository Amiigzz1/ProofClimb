// Invoke one explicitly reviewed module in its own process and checkout copy.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
try {
  const job = JSON.parse(readFileSync(0, 'utf8'))
  const { default: run } = await import(pathToFileURL(process.argv[2]).href)
  const result = await run(job)
  process.stdout.write(JSON.stringify(result))
} catch {
  console.error('Worker failed. Inspect the trusted program in isolation.')
  process.exitCode = 2
}
