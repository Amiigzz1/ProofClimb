// Source discovery is read-only. Only a caller-supplied local adapter can opt into execution.
import { lstatSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { generate } from './continuity.mjs'
import { branches } from './branches.mjs'
import { schema } from './schema.mjs'
import { discover } from './transitions.mjs'
import { proposals } from './probes.mjs'
import { digest, need } from './progress.mjs'
import { pathParts } from './plan.mjs'
import { sensitive, generated, exclude } from './research.mjs'
import { readObservations, shape } from './witness.mjs'

function inspect(root,policy,parse) {
  need(lstatSync(root).isDirectory(),'Supply a regular source directory')
  const files = [], entries = [], relations = [], warnings = [], migrations = []
  let total = 0
  for (const file of policy.files) {
    let path = root, stat
    for (const part of pathParts(file)) {
      need(!sensitive.test(part) && !generated.test(part) && !exclude.test(part),'Exclude sensitive, generated and dependency paths')
      path = join(path,part)
      stat = lstatSync(path)
      need(!stat.isSymbolicLink(),'Use unlinked sources')
    }
    total += stat.size
    need(stat.isFile() && stat.nlink===1 && stat.size<=1048576 && total<=8388608,'Limit regular sources to 1 MiB each and 8 MiB total')
    const raw = readFileSync(path)
    need(raw.length===stat.size,'Source changed during discovery')
    files.push({file,hash:digest(raw)})
    if (!parse) continue
    const text = new TextDecoder('utf-8',{fatal:true}).decode(raw)
    if (/\.sql$/i.test(file) || (/\.php$/i.test(file) && /\bSchema\s*::/i.test(text))) migrations.push(file)
    if (/\.sql$/i.test(file)) continue
    const found = branches(file,text,policy.explore.actions)
    for (const reason of found.warnings) warnings.push({file,reason})
    for (const item of found.entries) {
      if (entries.length===512) { warnings.push({file,reason:'Branch result limit reached'}); break }
      entries.push({file,...item})
    }
  }
  if (migrations.length) {
    const ddl = schema(root,migrations)
    need(ddl.files.every(x=>files.some(f=>f.file===x.path && f.hash===x.hash)),'Schema input drift')
    warnings.push(...ddl.unresolved.slice(0,64))
    if (ddl.relations.length>128 || ddl.unresolved.length>64) warnings.push({reason:'Schema result limit reached'})
    relations.push(...ddl.relations.slice(0,128))
  }
  return {revision:digest(files),files,entries,relations,warnings}
}

export function infer(root,input,{adapter,keep}={}) {
  const policy = structuredClone(input)
  need(policy?.version===2 && policy.explore && !Object.hasOwn(policy.explore,'inferred'),
    'Use an original version 2 continuity policy without inferred probes')
  const original = generate(policy)
  const settings = policy.explore
  let retained = null
  if (keep!==undefined) {
    shape(keep,['maxPaths','maxActions'],'new limits')
    need(Number.isSafeInteger(keep.maxPaths) && keep.maxPaths>=settings.maxPaths && keep.maxPaths<=512 &&
      Number.isSafeInteger(keep.maxActions) && keep.maxActions>=settings.maxActions && keep.maxActions<=32768,
      'Preserve both prior limits within the path and action ceilings')
    retained = {plan:original.plan_sha256,maxPaths:settings.maxPaths,maxActions:settings.maxActions}
    Object.assign(settings,keep)
  } else need(!settings.extend,'Retain the prior extension with increased limits')
  root = resolve(root)
  const source = inspect(root,policy,true)
  const pilot = adapter===undefined ? null : discover(policy,adapter)
  const {tests,omitted} = proposals(settings.actions,source.entries,source.relations,pilot)
  const unmapped = settings.actions.filter(action=>!source.entries.some(e=>e.action===action))
  need(inspect(root,policy,false).revision===source.revision,'Source changed during discovery')
  const basis = {source,pilot,unmapped,omitted,tests}
  const scope = 'Hypotheses from selected source and optional synthetic transitions. Review guards, data links and outcomes independently.'
  if (!tests.length) return {...basis,decision:'review',scope,policy:null,reason:'No supported workflow evidence'}
  settings.inferred = {source:source.revision,evidence:digest(basis),keep:retained,
    probes:tests.map(({rule,prefix,steps})=>({rule,prefix,steps}))}
  need(Buffer.byteLength(JSON.stringify(policy))<=1048576,'Split the generated policy at 1 MiB')
  const plan = generate(policy)
  const selected = plan.selection.inferredTests.filter(t=>t.fixture!==null).length
  return {...basis,decision:selected ? 'proposed' : 'review',scope,policy,plan:plan.plan_sha256,
    selected,unselected:tests.length-selected,carriedPaths:plan.selection.carriedPaths ?? 0}
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const [root,file,...args] = process.argv.slice(2)
    const out = args.at(-1)==='--policy' && args.pop()
    need(root && file && (!args.length || (args.length===3 && args[0]==='--keep' &&
      args.slice(1).every(s=>/^[1-9]\d{0,4}$/.test(s)))),'Use infer ROOT POLICY [--keep PATHS ACTIONS] [--policy]')
    const keep = args.length ? {maxPaths:Number(args[1]),maxActions:Number(args[2])} : undefined
    const result = infer(root,readObservations(file,24,true).data,{keep})
    if (result.decision==='review') process.exitCode = 2
    console.log(JSON.stringify(out && !process.exitCode ? result.policy : result))
  } catch (error) {
    console.log(JSON.stringify({decision:'review',reason:error.code ? 'Check source and policy files' : error.message}))
    process.exitCode = 2
  }
}
