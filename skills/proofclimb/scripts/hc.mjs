#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inventory } from './tools.mjs'
import { outline } from './outline.mjs'
import { run, sourceSnapshot } from './run.mjs'
import { plan } from './plan.mjs'
import { trace } from './trace.mjs'
import { contractFor, template } from './coverage.mjs'
import { htmlReport } from './report.mjs'

const dir = dirname(fileURLToPath(import.meta.url))
const usage = [
  'Explore   map ROOT | tools ROOT | find ROOT LITERAL [--limit N] | impact ROOT FILE [--depth N]',
  'Knowledge knowledge build ROOT STORE | knowledge search STORE QUERY | knowledge --help',
  'Connect   graph ROOT FILE [FIELD...] | runtime GRAPH_JSON EVENTS_JSON',
  'Survey    survey ROOT NEW_DIR FILE OBJECTIVE [FIELD...] | rules RUN [FIELD...]',
  'Mission   mission help | mission new ROOT NEW_DIR FILE OBJECTIVE [--ar] | mission resume ROOT [RUN]',
  'Index     atlas build|status ROOT STORE | atlas impact|show ROOT STORE FILE | atlas find ROOT STORE TERM',
  'Inspect   lens ROOT STORE FILE [--depth N] [--limit N] [--bytes N] [--cursor TOKEN] [--html|--html-ar]',
  'Specify   spec CONTRACT.json [ROOT RUN]',
  'Schedule  dispatch ROOT RUN [--parallel N] [--task ID] [--link ID OTHER]... [--ar]',
  'Recall    recall ROOT STORE CONTEXT QUERY [--file PATH] [--bytes N] [--limit N]',
  'Workflow  autoflow ROOT',
  'Focus     focus ROOT [--ast | --parsers ABS_NODE_MODULES] | focus score REPORT.json ORACLE.json',
  'Business  operations ROOT | effects FIRST.json REPEAT.json RELATIONS.json | policies ROOT',
  'Judge     judge FILE.json (repeated observations and independent rules)',
  'Observe   observations FILE.json (hypotheses only)',
  'Compare   compare METRICS.json (paired custom measurements only)',
  'Bridge    bridge ROOT [--path /api/orders/{id}] [--method GET] [--api-prefix /api] [--limit N]',
  'Infer     infer ROOT POLICY [--keep PATHS ACTIONS] [--examples FILE] [--policy]',
  'Restore   restore pin ARCHIVE | restore check ARCHIVE PIN RUN [REVIEW]',
  'Replay    continuity plan POLICY | continuity lock POLICY BEFORE EXPECTED',
  'Explore   Use a version 2 continuity policy for seeded paths, save points and transfer controls.',
  'Check     continuity challenge POLICY BEFORE EXPECTED PIN VARIANT | continuity check POLICY BEFORE EXPECTED PIN ROOT AUTHOR REVIEW',
  'Contrast  contrast generate DOMAIN.json | contrast check DOMAIN.json EXPECTED.json OBSERVED.json',
  'Check     preflight BEFORE.json (recorded test program outcomes before a repair)',
  'Verify    witness MATRIX.json (named assertions on baseline, clean, isolated faults and candidate)',
  'Database  schema ROOT FILE... (review SQL declarations and Laravel migrations in order)',
  'Model     behavior schema FIXTURE.json | behavior run FIXTURE.json CANDIDATE.json | behavior generate FIXTURE.json CANDIDATE.json NEW.test.mjs',
  'History   journal add|recall|review|suggest|export|inspect|import ROOT STORE CONTEXT ...',
  'Review    mission audit ROOT RUN | mission brief ROOT RUN TASK | review ROOT RUN ATLAS [JOURNAL CONTEXT]',
  'Transfer  mission pack ROOT RUN NEW_BUNDLE | mission restore ROOT NEW_RUN BUNDLE DIGEST',
  'Workers   fleet pins MODULES | fleet preview ROOT RUN | fleet simulate|run ROOT RUN TRUSTED_MODULES [--limit N]',
  'Organize  team RUN [--brief ROLE | --pin findings|rulings] | adapt ROOT RUN [--tasks] | memory save|recall ROOT STORE CONTEXT',
  'Test      lab TRUSTED_ADAPTER.mjs [--seed N] [--runs N] [--steps N] [--replay FILE.json]',
  'Evaluate  assess ROOT RUN TRUSTED_ADAPTER.mjs',
  'Inspect   dashboard RUN [--ar] | overview ROOT RUN [--ar] | history RUN',
  'Measure   benchmark [--against PREVIOUS.json]',
  'Review    links ROOT FILE [FIELD...] | coverage RUN ID REVISION [--template | --html | --html-ar]',
  'Prepare   start ROOT RUN FILE... | diff ROOT RUN | ready ROOT RUN TASK',
  'Report    report ROOT RUN [--html | --html-ar]',
  'Plan      outline ROOT FILE | plan RUN [--markdown | --pin] | packet ROOT RUN | trace RUN ID REVISION',
  'Evaluate  run revision ROOT FILE... | run check|record RUN ID BASE REVISION | run status RUN',
  'Review    panel start DIR CONFIG EVIDENCE [--review] | panel round DIR ID KEPT EVIDENCE | panel check DIR ID',
  'Keep run files outside the project. Memory save is opt-in. Lab and assess run trusted local adapters in child processes.'
].join('\n')
function need(value, issue) {
  if (!value) throw new Error(issue)
}
const hash = s => createHash('sha256').update(s).digest('hex')
function read(file) {
  need(lstatSync(file).isFile(), 'Expected a regular file')
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
}
const save = (file, object) => writeFileSync(file, JSON.stringify(object, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
function locations(root, runDir) {
  need(root && runDir, usage)
  root = resolve(root)
  runDir = resolve(runDir)
  need(lstatSync(root).isDirectory(), 'Expected a regular project root')
  const project = realpathSync(root)
  const actual = join(realpathSync(dirname(runDir)), basename(runDir))
  const rel = relative(project, actual)
  need(isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep), 'RUN must be outside the project')
  return { root, runDir, identity: hash(project) }
}
async function survey(root,runDir,file,objective,...fields) {
  locations(root,runDir)
  need(file && objective?.trim() && !lstatSync(runDir,{throwIfNoEntry:false}),'Use a focus file, objective and new private run')
  const { graph } = await import('./graph.mjs')
  const { links } = await import('./links.mjs')
  const { team,adapt } = await import('./team.mjs')
  const map = graph(root,file,fields)
  const data = links(root,file,fields)
  const proposal = outline(root,file,fields)
  const current = sourceSnapshot(resolve(root),Object.keys(map.hashes))
  need(current.files.every(f=>f.hash === map.hashes[f.path]),'Project changed during discovery. Repeat on a stable checkout.')
  mkdirSync(runDir,{mode:0o700})
  save(join(runDir,'graph.json'),map)
  save(join(runDir,'links.json'),data)
  save(join(runDir,'coordination.json'),{objective:objective.trim()})
  save(join(runDir,'tasks.json'),proposal.draft)
  save(join(runDir,'board.json'),plan(runDir))
  const roles = team(runDir)
  save(join(runDir,'team.json'),roles)
  save(join(runDir,'adapt.json'),adapt(root,runDir))
  return {decision:'draft',revision:map.revision,files:current.files.length,ruleCandidates:map.rules.length,
    warnings:map.warnings,assignments:roles.missing,ready:plan(runDir).ready,
    next:'Review the graph and leads. For durable work use mission init ROOT RUN. Keep scoped experiments separate.'}
}
function start(root, runDir, ...files) {
  const { identity } = locations(root, runDir)
  const snap = sourceSnapshot(resolve(root), files)
  const project = inventory(resolve(root))
  mkdirSync(runDir, { mode: 0o700 })
  save(join(runDir, 'scope.json'), { identity, ...snap })
  save(join(runDir, 'project.json'), project)
  mkdirSync(join(runDir, 'traces'), { mode: 0o700 })
  return { revision: snap.revision, files: snap.files.length, workspaces: project.workspaces.length,
    next: 'Review project.json. Include proof for each goal and guard in plan.json. Link discovery in tasks.json to the baseline trace.' }
}
function diff(root, runDir) {
  const { identity } = locations(root, runDir)
  need(lstatSync(runDir).isDirectory(), 'Expected a regular RUN directory')
  const before = read(join(runDir, 'scope.json'))
  need(before.identity === identity, 'Different checkout. Identify the intended project before proceeding.')
  const paths = before.files.map(f => f.path)
  const now = sourceSnapshot(resolve(root), paths, true)
  const original = new Map(before.files.map(f => [f.path, f.hash]))
  const changes = now.files.filter(f => original.get(f.path) !== f.hash).map(f => ({
    file: f.path, change: !f.hash ? 'removed' : !original.get(f.path) ? 'added' : 'modified'
  }))
  return { revision: now.revision, baseline: before.revision, changes, paths }
}
function packet(root, runDir) {
  const live = diff(root, runDir)
  const current = run('status', runDir)
  need(current.decision === 'status', current.reason ?? 'Invalid run')
  need(current.phase === 'active', 'Run stopped: ' + current.phase)
  const id = String(current.next)
  if (id === '0') need(live.baseline === live.revision, 'Restore or rebaseline before collecting the initial evidence')
  else need(current.keptRevision !== live.revision, 'Candidate matches the last kept revision')
  const { proof } = read(join(runDir, 'plan.json'))
  const traces = join(runDir, 'traces')
  need(lstatSync(traces).isDirectory(), 'Expected a regular traces directory')
  const file = join(traces, id + '.json')
  const folder = join(runDir, id)
  need(!lstatSync(file, { throwIfNoEntry: false }) && !lstatSync(folder, { throwIfNoEntry: false }),
    'This packet already exists. Reuse the existing files for this exact revision.')
  const domain = contractFor(runDir)
  const ledgers = join(runDir, 'coverage')
  const ledger = join(ledgers, id + '.json')
  if (domain) {
    if (!lstatSync(ledgers, { throwIfNoEntry: false })) mkdirSync(ledgers, { mode: 0o700 })
    need(lstatSync(ledgers).isDirectory() && !lstatSync(ledger, { throwIfNoEntry: false }),
      'Expected a private coverage directory and an unused round')
  }
  const observations = Object.entries(proof).map(([check, layer]) => ({ check, layer, result: null, file: null }))
  mkdirSync(folder, { mode: 0o700 })
  save(file, { revision: live.revision, observations })
  if (domain) save(ledger, template(domain, live.revision))
  return { id, base: current.kept ?? '-', revision: live.revision, trace: 'traces/' + id + '.json',
    ...(domain ? { coverage: 'coverage/' + id + '.json', required: domain.obligations.size } : {}),
    next: 'Collect real evidence in ' + id + '/. Fill each observation and recheck the revision before recording.' }
}

function inspectRun(root, runDir) {
  const live = diff(root, runDir)
  const current = run('status', runDir)
  need(current.decision === 'status', current.reason ?? 'Missing run')
  need(current.kept !== null, 'Need a recorded baseline')
  const original = read(join(runDir, 'log', '0.json'))
  need(original.revision === live.baseline && original.trace, 'Baseline requires matching scoped revision and proof')
  return { live, current, original, board: plan(runDir) }
}
async function ready(root, runDir, id) {
  const { live, current, original, board } = inspectRun(root, runDir)
  need(current.phase === 'active', 'Need an active recorded baseline or kept round')
  need(current.keptRevision === live.revision, 'Current files differ from the last kept revision. Inspect diff first.')
  const task = board.tasks.find(t => t.id === id)
  need(task?.kind === 'implement', 'Select an implementation task')
  need(board.ready.includes(id), 'Task is not ready. Inspect its dependencies, decisions and evidence in plan.')
  const spec = new Map(read(join(runDir, 'tasks.json')).tasks.map(t => [t.id, t]))
  const ancestors = new Set(task.after)
  for (const key of ancestors) for (const dep of spec.get(key).after ?? []) ancestors.add(dep)
  let discovered = false
  const untraced = new Set(original.failedGoals)
  for (const key of ancestors) {
    const { kind, trace } = spec.get(key)
    const baseline = trace?.id === '0' && trace.revision === live.baseline
    const kept = current.kept !== '0' && trace?.id === current.kept && trace.revision === live.revision
    if (kind === 'implement') need(kept, 'Prior implementation must be verified on the kept revision. Group coupled edits in one task.')
    if (trace) need(baseline || kept, 'Prerequisite trace must match the baseline or the current kept revision')
    if (kind === 'discover' && baseline) {
      discovered = true
      for (const goal of untraced) if (trace.expect[goal] === false) untraced.delete(goal)
    }
  }
  need(discovered, 'Link a completed discovery task to the baseline trace')
  need(!untraced.size, 'Link discovery to each failed goal in this run: ' + [...untraced].join(', '))
  need(task.writes.length && task.writes.every(f => live.paths.includes(f)),
    'Declare exact implementation files inside the frozen scope')
  if (lstatSync(join(runDir, 'coordination.json'), {throwIfNoEntry:false})) {
    const { adapt } = await import('./team.mjs')
    const update = adapt(root,runDir)
    need(!update.affected.includes(id), 'Task needs fresh investigation. Inspect adapt before editing.')
  }
  return { decision: 'ready', task: id, revision: live.revision, kept: current.kept, remaining: current.remaining,
    writes: task.writes, acceptance: task.accept, basis: task.basis,
    note: 'Scope and stated prerequisites matched. Respect the authorized task and protect unrelated edits.' }
}

async function report(root, runDir, updated) {
  const { live, current, original, board } = inspectRun(root, runDir)
  const { proof, guards, objective } = read(join(runDir, 'plan.json'))
  const before = trace(runDir, '0', original.revision, proof).claims
  const after = trace(runDir, current.kept, current.keptRevision, proof).claims
  const claims = after.map(({ check, required, result, files }, index) => ({
    check, role: guards.includes(check) ? 'guard' : 'goal', layer: required,
    before: before[index].result, after: result,
    baselineFiles: before[index].files.map(f => '0/' + f),
    keptFiles: files.map(f => current.kept + '/' + f)
  }))
  const reasons = []
  if (current.phase !== 'complete') reasons.push('Run phase is ' + current.phase)
  if (live.revision !== current.keptRevision) reasons.push('Current files differ from the last kept revision')
  if (!board.complete) reasons.push('Unfinished tasks: ' + [...board.ready, ...board.blocked].join(', '))
  if (lstatSync(join(runDir,'coordination.json'), {throwIfNoEntry:false})) {
    const result = updated ?? (await import('./team.mjs')).adapt(root,runDir)
    for (const lead of result.leads) reasons.push(lead.reason)
  }
  const declared = new Set(board.tasks.filter(t => t.kind === 'implement' && t.state === 'done').flatMap(t => t.writes))
  const unexpected = live.changes.filter(c => !declared.has(c.file)).map(c => c.file)
  if (unexpected.length) reasons.push('Scoped changes outside completed tasks: ' + unexpected.join(', '))
  for (const t of read(join(runDir, 'tasks.json')).tasks) {
    if (t.kind === 'discover' || !t.trace) continue
    if (t.trace.id !== current.kept || t.trace.revision !== current.keptRevision)
      reasons.push('Recheck ' + t.id + ' on the kept revision')
  }
  const kept = read(join(runDir, 'log', current.kept + '.json'))
  return { decision: reasons.length ? 'pending' : 'complete', objective, reasons,
    ...(kept.coverage ? { coverage: kept.coverage } : {}),
    ...(kept.lab ? { lab: kept.lab } : {}),
    phase: current.phase, kept: current.kept, keptRevision: current.keptRevision, currentRevision: live.revision,
    claims, changes: live.changes, tasks: board.tasks, ready: board.ready, blocked: board.blocked, done: board.done,
    note: 'Claims compare the recorded baseline and kept round. Inspect unselected paths and real-world effects separately.' }
}

function history(dir) {
  const status = run('status', dir)
  need(status.decision === 'status', status.reason)
  const rounds = Array.from({length:status.next}, (_,i) => {
    const { id, decision, revision, reasons } = read(join(dir,'log',i + '.json'))
    const recovery = decision === 'reject' ? 'Verify restoration before continuing' : 'Keep this revision available'
    return { id, decision, revision, reasons, recovery }
  })
  return {phase:status.phase,kept:status.kept,rounds}
}

async function overview(root,dir,flag) {
  locations(root,dir)
  const { readDashboard,htmlDashboard } = await import('./dashboard.mjs')
  const { team,adapt } = await import('./team.mjs')
  const { rules } = await import('./rules.mjs')
  if (lstatSync(join(dir, 'mission.json'), { throwIfNoEntry: false })) {
    const { inspect } = await import('./mission.mjs')
    const data = readDashboard(dir, { board: inspect(root, dir) })
    // Survey snapshots can describe an older revision. Show the live board first.
    delete data.adapt
    if (data.graph) {
      data.team = team(dir)
      data.rules = rules(dir)
      data.graph.rules = data.rules.rules
    }
    return htmlDashboard(data, flag === '--ar')
  }
  const data = readDashboard(dir)
  data.board = plan(dir)
  data.team = team(dir)
  data.adapt = adapt(root,dir)
  data.rules = rules(dir)
  data.graph.rules = data.rules.rules
  if (lstatSync(join(dir,'log'),{throwIfNoEntry:false})) {
    data.history = history(dir)
    if (lstatSync(join(dir,'scope.json'),{throwIfNoEntry:false})) data.report = await report(root,dir,data.adapt)
  }
  return htmlDashboard(data,flag==='--ar')
}

const [command, ...args] = process.argv.slice(2)
try {
  if (!command || ['help', '--help', '-h'].includes(command)) console.log(usage)
  else if (command === 'knowledge') {
    const choices = process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python']
    const python = choices.find(exe => spawnSync(exe, ['-I', '-B', '-c', 'import sys; sys.exit(sys.version_info < (3,9))'],
      { timeout: 10000, windowsHide: true }).status === 0)
    need(python, 'Knowledge requires Python 3.9+')
    const child = spawnSync(python, ['-I', '-B', join(dir, 'knowledge.py'), ...args],
      { stdio: 'inherit', windowsHide: true })
    if (child.error) throw child.error
    process.exitCode = child.status ?? 2
  }
  else if (command === 'lens') {
    const { lens } = await import('./lens.mjs')
    const result = lens(...args)
    console.log(typeof result === 'string' ? result : JSON.stringify(result))
  }
  else if (command === 'spec') {
    const { spec } = await import('./spec.mjs')
    need(args.length === 1 || args.length === 3, usage)
    const result = spec(...args)
    console.log(JSON.stringify(result, null, 2))
    if (result.decision === 'review') process.exitCode = 2
  }
  else if (command === 'mission') {
    const { mission, usage: instructions } = await import('./mission.mjs')
    const [action, root, runDir, file, objective, flag] = args
    if (!action || ['help', '--help'].includes(action)) console.log(instructions)
    else if (action === 'new') {
      need(args.length === 5 || args.length === 6 && flag === '--ar', instructions)
      await survey(root, runDir, file, objective)
      console.log(JSON.stringify(mission('init', root, runDir, ...args.slice(5)), null, 2))
    } else console.log(JSON.stringify(mission(...args), null, 2))
  }
  else if (['start', 'diff', 'ready', 'outline', 'report', 'packet'].includes(command)) {
    const format = command === 'report' && args.length === 3 && ['--html', '--html-ar'].includes(args[2]) && args.pop()
    need(command === 'start' ? args.length >= 3 : args.length === (command === 'ready' ? 3 : 2), usage)
    const result = await ({ start, diff, ready, outline, report, packet })[command](...args)
    console.log(format ? htmlReport(result, format === '--html-ar') : JSON.stringify(result, null, 2))
    if (result.decision === 'pending') process.exitCode = 2
  } else if (command === 'survey') {
    need(args.length>=4,usage)
    console.log(JSON.stringify(await survey(...args),null,2))
  } else if (command === 'overview') {
    need(args.length===2 || args.length===3 && args[2]==='--ar',usage)
    console.log(await overview(...args))
  } else if (command === 'history') {
    need(args.length === 1, usage)
    console.log(JSON.stringify(history(args[0]),null,2))
  } else {
    const search = ['find', 'impact'].includes(command)
    const team = ['team','adapt'].includes(command)
    need(search || team || ['dispatch','recall','compare','observations','autoflow','focus','operations','effects','policies','judge','bridge','contrast','continuity','restore','infer','preflight','witness','schema','review','fleet','atlas','behavior','journal','map','tools','trace','plan','panel','run','coverage','links','graph','runtime','memory','lab','assess','dashboard','rules','benchmark'].includes(command), usage)
    const target = join(dir, (search ? 'research' : team ? 'team' : command) + '.mjs')
    const child = spawnSync(process.execPath, [target, ...(search || team ? [command] : []), ...args], { stdio: 'inherit', windowsHide:true })
    if (child.error) throw child.error
    process.exitCode = child.status ?? 2
  }
} catch (err) {
  console.log(JSON.stringify({ decision: 'pending', reason: err.message }))
  process.exitCode = 2
}
