// Synthetic role labels demonstrate the file protocol. Both passes run in this process.
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { capture, continuity, reproduce } from '../../skills/proofclimb/scripts/continuity.mjs'
import { digest } from '../../skills/proofclimb/scripts/progress.mjs'
import { sourceSnapshot } from '../../skills/proofclimb/scripts/run.mjs'
import { meter } from './meter.mjs'
import { desks } from './desks.mjs'

const transfer = process.argv.includes('--transfer')
const adapter = transfer ? desks : meter
const root = fileURLToPath(new URL('.',import.meta.url))
const file = join(root,transfer ? 'transfer.json' : 'policy.json')
const policy = JSON.parse(readFileSync(file,'utf8'))
const folder = mkdtempSync(join(tmpdir(),'proofclimb-demo-'))
const suite = digest(readFileSync(fileURLToPath(import.meta.url)))
const environment = digest([process.version,process.platform,process.arch])
const merged = sourceSnapshot(root,policy.files).revision

function collect(actor,version) {
  const revision = version === 'new' ? merged : digest([merged,version])
  const report = capture(policy,{actor,execution:actor+'-run',suite,environment,revision},adapter('old'),adapter(version))
  const path = join(folder,actor+'.json')
  writeFileSync(path,JSON.stringify(report),{flag:'wx',mode:0o600})
  return path
}

try {
  const args = [file,collect('baseline','old'),collect('reference','new')]
  const frozen = continuity('lock',...args)
  args.push(frozen.lock_sha256)
  const defect = transfer ? 'misassigned' : 'lost-credit'
  const variant = reproduce(...args,collect('variant',defect),{
    legacy:adapter('old'),expected:adapter('new'),variant:adapter(defect)
  })
  const result = continuity('check',...args,root,collect('author','new'),collect('repeat','new'))
  console.log(JSON.stringify({scope:'Local fixture and simulated roles only',variant,result,...(transfer ? {readers:frozen.readers} : {})},null,2))
  if (variant.decision !== 'exposed' || result.decision !== 'matched') process.exitCode = 1
} finally {
  rmSync(folder,{recursive:true,force:true})
}
