// Source discovery is read-only. Only a caller-supplied local adapter can opt into execution.
import { lstatSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { generate } from './continuity.mjs'
import { branches } from './branches.mjs'
import { schema } from './schema.mjs'
import { discover } from './transitions.mjs'
import { guide } from './guided.mjs'
import { relationTests } from './relations.mjs'
import { prepareScenarios, scenarios } from './scenarios.mjs'
import { temporal, temporalLimits } from './temporal.mjs'
import { proposals } from './probes.mjs'
import { blend, journeys, limits, remembered } from './journeys.mjs'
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

export function infer(root,input,options={}) {
  need(!Object.hasOwn(options,'guide'),'Use guided for coverage-directed proposals')
  const {adapter,keep,search,temporal:time,scenarios:config,relations,guided,examples=[]} = options
  const policy = structuredClone(input)
  need(policy?.version===2 && policy.explore,'Use a version 2 continuity policy')
  if (policy.explore.inferred) need(keep && !policy.explore.inferred.keep?.prior,
    'Use keep to extend an inferred plan once. Run further supplements separately')
  const original = generate(policy)
  const settings = policy.explore
  let retained = null
  if (keep!==undefined) {
    shape(keep,['maxPaths','maxActions'],'new limits')
    need(Number.isSafeInteger(keep.maxPaths) && keep.maxPaths>=settings.maxPaths && keep.maxPaths<=512 &&
      Number.isSafeInteger(keep.maxActions) && keep.maxActions>=settings.maxActions && keep.maxActions<=32768,
      'Preserve both prior limits within the path and action ceilings')
    retained = {plan:original.plan_sha256,maxPaths:settings.maxPaths,maxActions:settings.maxActions}
    if (settings.inferred) retained.prior = settings.inferred
    Object.assign(settings,keep)
  } else need(!settings.extend,'Retain the prior extension with increased limits')
  if (search!==undefined) limits(search,adapter)
  if (time!==undefined) temporalLimits(time,adapter,settings.actions)
  const scenarioOptions = config===undefined ? null : prepareScenarios(config,policy,adapter)
  const regressions = remembered(policy,examples,retained ? original : null)
  root = resolve(root)
  const source = inspect(root,policy,true)
  const pilot = adapter===undefined ? null : discover(policy,adapter)
  let {tests,omitted} = proposals(settings.actions,source.entries,source.relations,pilot)
  const route = search===undefined ? null : journeys(policy,pilot,adapter,search)
  if (route || regressions.length) {
    const mixed = blend(tests,route,regressions,pilot,policy.checks)
    tests = mixed.tests
    omitted += mixed.overflow
  }
  const timeline = time===undefined ? null : temporal(policy,pilot,adapter,time)
  function interleave(priority,extra) {
    const unique = new Map()
    function add(item) {
      if (!item) return
      const key = digest([item.prefix,item.steps])
      if (!unique.has(key)) unique.set(key,item)
    }
    priority.forEach(add)
    for (let i=0;i<Math.max(tests.length,extra.length);i++) {
      add(extra[i])
      add(tests[i])
    }
    tests = [...unique.values()].slice(0,192)
    omitted += unique.size-tests.length
  }
  if (timeline) interleave(regressions.concat(timeline.tests.filter(t=>t.rule==='milestone')),
    timeline.tests.filter(t=>t.rule!=='milestone'))
  const trial = scenarioOptions && scenarios(policy,source,pilot,scenarioOptions)
  if (trial) {
    interleave(tests.filter(t=>['regression','target','milestone'].includes(t.rule)),trial.tests)
    omitted += trial.omitted
  }
  const related = relations===undefined ? null : relationTests(original,policy,pilot,relations)
  if (related) {
    interleave(tests.filter(t=>['regression','target','milestone','ordered'].includes(t.rule)),related.tests)
    omitted += related.omitted
  }
  const guidedPlan = guided===undefined ? null : guide(policy,pilot,adapter,guided)
  if (guidedPlan) {
    interleave(tests.filter(t=>['regression','target','milestone','ordered'].includes(t.rule)),guidedPlan.tests)
    omitted += guidedPlan.omitted
  }
  if (!tests.length && route?.goals.length) {
    const goals = new Set(route.goals)
    const control = original.paths.find(p=>p.lane==='resume' && p.prefix.length<=32 && p.steps.length<=32 &&
      goals.has(digest(p.prefix.slice(0,1))))
    if (control) tests.push({rule:'target',prefix:control.prefix,steps:control.steps,fields:[]})
  }
  const unmapped = settings.actions.filter(action=>!source.entries.some(e=>e.action===action))
  need(inspect(root,policy,false).revision===source.revision,'Source changed during discovery')
  const basis = {source,pilot,unmapped,omitted,tests}
  if (route) {
    const {tests:guided,goals,...summary} = route
    basis.search = {...summary,proposed:guided.length,goals:goals.length}
  }
  if (timeline) {
    const {tests:timed,hits,...summary} = timeline
    basis.temporal = {...summary,proposed:timed.length}
  }
  if (trial) {
    const {tests:extra,...diagnostics} = trial
    basis.scenarios = {...diagnostics,proposed:extra.length}
    if (scenarioOptions.program) basis.scenarios.schedulePin = digest(scenarioOptions.program)
  }
  if (related) {
    const {tests:extra,...evidence} = related
    basis.relations = {...evidence,proposed:extra.length}
  }
  if (guidedPlan) {
    const {tests:extra,featuresByProbe,selectionPin,...summary} = guidedPlan
    basis.guided = {...summary,proposed:extra.length}
  }
  if (regressions.length) basis.regressionPins = examples.map(e=>e.pin)
  const scope = 'Hypotheses from selected source and optional synthetic transitions. Review guards, data links and outcomes independently.'
  if (!tests.length) return {...basis,decision:'review',scope,policy:null,reason:'No supported workflow evidence'}
  settings.inferred = {source:source.revision,evidence:digest(basis),keep:retained,
    probes:tests.map(({rule,prefix,steps})=>({rule,prefix,steps}))}
  need(Buffer.byteLength(JSON.stringify(policy))<=1048576,'Split the generated policy at 1 MiB')
  const plan = generate(policy)
  const selected = plan.selection.inferredTests.filter(t=>t.fixture!==null).length
  const missing = plan.selection.inferredTests.filter(t=>t.rule==='regression' && !t.fixture)
  // A saved regression or an existing control may already exercise the requested target.
  let target = null
  if (route?.targetRequested) {
    const goals = new Set(route.goals)
    for (const path of plan.paths) {
      if (path.lane!=='fresh') continue
      const at = path.steps.slice(0,route.depth).findIndex((_,i)=>goals.has(digest(path.steps.slice(0,i+1))))
      if (at!==-1 && (!target || at+1<target.step)) target = {id:path.id,step:at+1}
    }
  }
  // A longer sequence already retained can satisfy the same predicate as a short proposed probe.
  const milestones = timeline?.targets.map(({id})=>({id,selected:null,step:null}))
  if (milestones?.length) {
    const hits = new Map(timeline.hits)
    const index = new Map(milestones.map(m=>[m.id,m]))
    for (const p of plan.paths) {
      if (p.lane!=='fresh') continue
      for (let i=1;i<=Math.min(p.steps.length,timeline.depth);i++) {
        for (const id of hits.get(digest(p.steps.slice(0,i))) ?? []) {
          const m = index.get(id)
          if (m.step===null || m.step>i) Object.assign(m,{selected:p.id,step:i})
        }
      }
    }
  }
  // Count only actually selected complete actor orders, including already retained prefixes.
  const orders = scenarioOptions?.program?.cases.map(({steps,actors,switches})=>{
    const found = plan.paths.find(p=>p.lane==='fresh' && steps.every((t,i)=>p.steps[i]===t))
    return {steps,actors,switches,selected:found?.id ?? null}
  })
  if (related) {
    const fresh = plan.paths.filter(p=>p.lane==='fresh')
    const indexed = new Map(fresh.map(p=>[digest([p.prefix,p.steps]),p.fixture]))
    const find = seq=>fresh.find(p=>seq.every((t,i)=>p.steps[i]===t))?.id ?? null
    basis.relationCoverage = related.cases.map(({id,source,followup},i)=>{
      const {prefix} = related.tests[i]
      const fixture = indexed.get(digest([prefix,followup])) ?? null
      return {id,source:find(source),followup:find(followup),fixture}
    })
  }
  if (guidedPlan) {
    // A transformed probe can coincide with an earlier rule. Require both the
    // exact cut and the complete action list in a selected reader group.
    const index = new Map(plan.paths.filter(p=>p.lane==='resume').map(p=>[digest([p.prefix,p.steps]),p.fixture]))
    const probes = guidedPlan.tests.map(({rule,prefix,steps})=>({
      rule,fixture:index.get(digest([prefix,steps])) ?? null
    }))
    const fitted = probes.filter(p=>p.fixture!==null).length
    const represented = new Set()
    for (const [i,p] of probes.entries()) if (p.fixture)
      for (const feature of guidedPlan.featuresByProbe[i]) represented.add(feature)
    basis.processPin = digest([plan.plan_sha256,basis.pilot,basis.guided])
    basis.guidedCoverage = {selected:fitted,unselected:probes.length-fitted,probes,
      selectionPin:guidedPlan.selectionPin,represented:represented.size,
      missing:guidedPlan.features-represented.size}
  }
  const scheduled = orders?.some(c=>c.selected)
  const reason = missing.length ? 'A required prior failure is outside the budget'
    : orders && !scheduled ? 'No requested actor order fits the selected plan'
    : milestones?.some(t=>!t.selected) ? 'A temporal goal was not reached in the selected plan'
    : route?.targetRequested && !target ? 'No selected example reached the requested reference target' : null
  return {...basis,decision:(selected || scheduled || target || milestones?.length) && !reason ? 'proposed' : 'review',...(reason ? {reason} : {}),...(target ? {target} : {}),scope,policy,plan:plan.plan_sha256,
    ...(milestones ? {milestones} : {}),...(orders ? {orders} : {}),selected,unselected:tests.length-selected,carriedPaths:plan.selection.carriedPaths ?? 0}
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const [root,file,...args] = process.argv.slice(2)
    const out = args.at(-1)==='--policy' && args.pop()
    const at = args.indexOf('--examples')
    let examples
    if (at!==-1) {
      need(args[at+1],'Supply a JSON array of pinned reproductions')
      examples = readObservations(args.splice(at,2)[1],24,true).data
      need(Array.isArray(examples) && examples.length,'Supply at least one example')
    }
    need(root && file && (!args.length || (args.length===3 && args[0]==='--keep' &&
      args.slice(1).every(s=>/^[1-9]\d{0,4}$/.test(s)))),'Use infer ROOT POLICY [--keep PATHS ACTIONS] [--examples FILE] [--policy]')
    const keep = args.length ? {maxPaths:Number(args[1]),maxActions:Number(args[2])} : undefined
    const result = infer(root,readObservations(file,24,true).data,{keep,examples})
    if (result.decision==='review') process.exitCode = 2
    console.log(JSON.stringify(out && !process.exitCode ? result.policy : result))
  } catch (error) {
    console.log(JSON.stringify({decision:'review',reason:error.code ? 'Check source and policy files' : error.message}))
    process.exitCode = 2
  }
}
