import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from '../../skills/proofclimb/scripts/run.mjs'
import { evaluate } from './evaluate.mjs'

const directory = mkdtempSync(join(tmpdir(), 'proofclimb-demo-'))
const plan = new URL('../../skills/proofclimb/assets/plan.json', import.meta.url)
const source = readFileSync(new URL('./site.mjs', import.meta.url))

try {
  copyFileSync(plan, join(directory, 'plan.json'))
  let kept = '-'
  for (const [id, variant] of ['baseline', 'ui-only', 'candidate'].entries()) {
    const round = join(directory, String(id))
    mkdirSync(round)
    const checks = evaluate(variant)
    writeFileSync(join(round, 'checks.json'), JSON.stringify(checks, null, 2))
    const revision = createHash('sha256').update(source).update(variant).digest('hex')
    const result = run('record', directory, String(id), kept, revision)
    if (result.decision === 'pending') throw new Error(result.reason)
    kept = result.kept
    const failed = [...result.failedGoals, ...result.failedGuards]
    console.log(id, variant, '→', result.decision, '| kept', kept, '|', failed.join(', ') || 'all checks passed')
  }
  const summary = run('status', directory)
  if (summary.phase !== 'complete' || summary.kept !== '2') process.exitCode = 1
} finally {
  rmSync(directory, { recursive: true, force: true })
}
