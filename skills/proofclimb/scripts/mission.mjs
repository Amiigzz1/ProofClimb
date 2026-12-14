// Durable local scheduling. Actions, checks and evidence are data, never shell commands.
import { lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { ordered, read } from './plan.mjs'
import { draftDecision } from './outline.mjs'
import { buildRoadmap } from './roadmap.mjs'
import { sourceSnapshot } from './run.mjs'
import { digest, differences, loadState, need, pathsFor, progress, proofs } from './progress.mjs'

export const usage = [
  'mission new ROOT RUN FILE OBJECTIVE [--ar] | init ROOT RUN [--ar]',
  'mission list ROOT | resume ROOT [RUN] | status ROOT RUN | recover ROOT RUN',
  'mission adopt ROOT RUN DISCOVERY OBSERVED FILE... | approve ROOT RUN PLAN_HASH CONSENT_NOTE',
  'mission checkpoint ROOT RUN TASK NEXT_STEP | finish ROOT RUN TASK OBSERVED FILE...',
  'mission block|unblock ROOT RUN TASK REASON | pause|rebase ROOT RUN REASON | continue ROOT RUN'
].join('\n')

const exists = file => lstatSync(file, { throwIfNoEntry: false })
const parse = (dir, file) => JSON.parse(read(dir, file).toString().replace(/^\uFEFF/, ''))
function note(value) {
  need(typeof value === 'string' && /[\p{L}\p{N}]/u.test(value) &&
    !/^(?:done|ok|pass|todo|tbd|n\/a|تم)[.!?]*$/i.test(value.trim()), 'Describe the observation, consent or next step')
  return value.trim()
}

function outside(root, dir) {
  const rel = relative(root, dir)
  need(isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep), 'Keep private records outside the project')
}
function directory(path) {
  need(path && exists(path)?.isDirectory(), 'Expected a regular directory')
  return realpathSync.native(resolve(path))
}
function save(file, value, fresh = false) {
  const data = JSON.stringify(value, null, 2) + '\n'
  const options = { flag: 'wx', mode: 0o600 }
  if (fresh) return writeFileSync(file, data, options)
  const old = exists(file)
  need(!old || (old.isFile() && old.nlink === 1), 'Use a regular, private record')
  const temp = file + '.' + randomUUID()
  writeFileSync(temp, data, options)
  try { renameSync(temp, file) }
  finally { if (exists(temp)) unlinkSync(temp) }
}
function index(root, create) {
  const home = resolve(process.env.CODEX_HOME || join(homedir(), '.codex'))
  const path = join(home, 'proofclimb-missions', digest(root))
  outside(root, path)
  if (create) {
    mkdirSync(home, { recursive: true, mode: 0o700 })
    outside(root, join(realpathSync(home), 'proofclimb-missions', digest(root)))
    for (const dir of [join(home, 'proofclimb-missions'), path]) {
      if (!exists(dir)) mkdirSync(dir, { mode: 0o700 })
      directory(dir)
    }
  }
  return path
}
function list(root) {
  const dir = index(root, false)
  if (!exists(dir)) return []
  outside(root, directory(dir))
  return readdirSync(dir).filter(name => /^[a-f0-9]{64}\.json$/.test(name)).map(name => {
    const { run } = parse(dir, name)
    if (!exists(run)) return { run, status: 'missing' }
    try {
      const { objective, status, active, next, done, tasks } = inspect(root, run)
      return { run, objective, status, active, next, completed: done.length, total: tasks.length }
    } catch (error) { return { run, status: 'review', reason: error.message } }
  })
}

function verifyShape(roadmap) {
  const rows = ordered(roadmap)
  const deps = new Set(rows.flatMap(t => t.after ?? []))
  const ends = rows.filter(t => !deps.has(t.id))
  need(ends.length === 1 && ends[0].kind === 'verify', 'End with one verification task covering every branch')
  return rows
}
function context(root, run, init) {
  const identity = digest(root)
  const initial = parse(run, 'tasks.json')
  let roadmap = initial
  let state
  if (init) {
    need(!exists(join(run, 'mission.json')) && !exists(join(run, 'scope.json')),
      'Use a survey or a fresh planning directory, separate from scoped experiments')
    const objective = initial.objective || parse(run, 'coordination.json').objective
    const graph = exists(join(run, 'graph.json')) && parse(run, 'graph.json')
    const draft = { ...initial, inputs: initial.inputs ?? Object.keys(graph?.hashes ?? {}) }
    roadmap = buildRoadmap(draft, { objective, language: init })
    // Keep historical attachments for manual review. A draft never grants completion.
    for (const task of roadmap.tasks) {
      delete task.evidence
      delete task.basis
      delete task.trace
    }
    const baseline = sourceSnapshot(root, pathsFor(roadmap))
    if (graph) need(baseline.files.every(f => !(f.path in graph.hashes) || f.hash === graph.hashes[f.path]),
      'Survey files changed. Reconcile the discovery before planning.')
    state = { version: 1, identity, anchor: baseline.revision, snapshot: baseline,
      approval: null, active: null, paused: false, blocks: [], records: [], events: [] }
  } else {
    state = loadState(read(run, 'mission.json'))
    need(state.identity === identity, 'Different checkout. Find the intended mission.')
  }
  const rows = verifyShape(roadmap)
  const paths = pathsFor(roadmap)
  const all = sourceSnapshot(root, [...paths, ...state.snapshot.files.map(f => f.path)], true)
  const live = all.files.length === paths.length ? all : sourceSnapshot(root, paths, true)
  const changes = differences(state.snapshot, all)
  const evidence = path => read(run, path)
  const view = () => progress(roadmap, rows, state, evidence, live)
  return { state, live, changes, view, initial, roadmap, evidence }
}

export function inspect(root, run) {
  root = directory(root)
  run = directory(run)
  outside(root, run)
  return { run, ...context(root, run).view() }
}

function record(state, action, details = {}) {
  state.events.push({ action, at: new Date().toISOString(), ...details })
}
function dispatch(state, view) {
  const board = view()
  if (board.status !== 'ready') return
  const task = board.tasks.find(t => t.id === board.next)
  state.active = { id: task.id, basis: task.basis, checkpoint: task.action, start: state.snapshot }
  record(state, 'start', { id: task.id, basis: task.basis, revision: state.snapshot.revision })
}

function apply(ctx, action, args) {
  const { state, changes, view, live, evidence } = ctx
  const board = view()
  const [id, description, ...files] = args
  const task = board.tasks.find(t => t.id === id)
  if (action === 'init') {
    record(state, 'init', { planHash: board.planHash, revision: live.revision })
    return
  }
  if (action === 'rebase') {
    need(args.length === 1 && (board.status === 'review' || state.approval && !board.approved), usage)
    record(state, action, { reason: note(id), revision: live.revision, interrupted: state.active })
    state.approval = null
    state.active = null
    state.paused = false
    if (changes.length) state.records = []
    state.snapshot = live
    state.anchor = live.revision
    return
  }
  if (action === 'pause') {
    need(args.length === 1 && board.approved && !board.complete, usage)
    state.paused = true
    record(state, action, { reason: note(id) })
    return
  }
  if (action === 'approve') {
    need(args.length === 2 && board.status === 'awaiting_approval' && !state.active && !changes.length,
      'Review any drift or interrupted work before approval')
    need(id === board.planHash, 'Plan changed. Present the current plan for approval.')
    need(!board.tasks.some(t => t.decisions?.includes(draftDecision)),
      'Refine the generated change task in tasks.json before presenting the plan for approval')
    state.snapshot = live
    state.anchor = live.revision
    state.approval = { planHash: id, consent: note(description), revision: live.revision }
    record(state, action, { ...state.approval, roadmap: ctx.roadmap })
  } else if (action === 'continue') {
    need(!args.length && board.approved && !changes.length && !board.complete,
      'Continue requires matching approval and a reconciled source checkpoint')
    if (board.status === 'review') {
      need(state.active && !differences(state.active.start, live).length,
        'Reconcile the interrupted edits before revisiting prerequisites')
      record(state, 'suspend', { interrupted: state.active, reason: 'Recheck prerequisites' })
      state.active = null
    }
    state.paused = false
    record(state, action)
  } else if (action === 'unblock') {
    need(args.length === 2 && board.approved && !changes.length && board.status !== 'review' &&
      state.blocks.some(b => b.id === id), 'Select a blocked task on the approved plan')
    state.blocks = state.blocks.filter(b => b.id !== id)
    record(state, action, { id, reason: note(description) })
  } else {
    need(task, 'Select a task on the roadmap')
    if (action === 'adopt') {
      need(board.status === 'awaiting_approval' && !state.active && !changes.length &&
        task.kind === 'discover' && ['waiting', 'stale'].includes(task.state),
      'Adopt only reviewed, eligible discovery evidence before approval')
    } else {
      need(board.approved && (!state.paused || action === 'checkpoint') && task.state === 'active' && board.active === id &&
        state.active.basis === task.basis, 'Need the active task on the approved plan with matching prerequisites')
      need(changes.every(p => task.writes.includes(p)), 'Changes outside the active task. Review the checkout.')
    }
    if (action === 'block') {
      need(args.length === 2 && !differences(state.active.start, live).length,
        'Preserve partial edits with a checkpoint or verify restoration before moving on')
      const block = { id, reason: note(description) }
      state.blocks.push(block)
      state.active = null
      state.snapshot = live
      record(state, action, block)
    } else if (action === 'checkpoint') {
      need(args.length === 2, usage)
      state.active.checkpoint = note(description)
      state.snapshot = live
      record(state, action, { id, checkpoint: state.active.checkpoint, revision: live.revision })
    } else {
      need(['adopt', 'finish'].includes(action), usage)
      if (task.kind === 'implement') {
        need(task.observed || differences(state.active.start, live).length,
          'No implementation change observed. Check the task scope and desired behavior.')
      }
      const result = { id, basis: task.basis, observed: note(description), proof: proofs(files, evidence),
        revision: live.revision, event: state.events.length }
      state.records = [...state.records.filter(r => r.id !== id), result]
      state.snapshot = live
      state.active = null
      record(state, action, result)
      need(view().done.includes(id), 'Result did not satisfy the recorded prerequisites')
    }
  }
  dispatch(state, view)
}

// One writer per mission. mission.json is authoritative even if the display cache is interrupted.
export function mission(action, root, run, ...args) {
  need(action && root, usage)
  root = directory(root)
  if (action === 'list' || action === 'resume' && !run) {
    need(!run && !args.length, usage)
    const missions = list(root)
    if (action === 'list') return { missions }
    const open = missions.filter(m => !['complete', 'missing'].includes(m.status))
    const choices = open.length ? open : missions.filter(m => m.status === 'complete')
    if (choices.length !== 1) return { status: choices.length ? 'choose' : 'missing', missions }
    run = choices[0].run
  }
  need(run, usage)
  if (['resume', 'status'].includes(action)) {
    need(!args.length, usage)
    return inspect(root, run)
  }
  if (action === 'recover') {
    need(!args.length, usage)
    const board = inspect(root, run)
    const pid = Number(read(board.run, 'mission.lock').toString())
    need(Number.isSafeInteger(pid) && pid > 0, 'Inspect the invalid mission lock manually')
    let absent = false
    try { process.kill(pid, 0) } catch (error) { absent = error.code === 'ESRCH' }
    need(absent, 'A mission writer may still be running')
    const lock = join(board.run, 'mission.lock')
    renameSync(lock, lock + '.retired-' + randomUUID())
    return { ...board, recovered: true }
  }
  need(['init', 'adopt', 'approve', 'checkpoint', 'finish', 'pause', 'continue', 'block', 'unblock', 'rebase'].includes(action), usage)
  run = directory(run)
  outside(root, run)
  const init = action === 'init'
  if (init) need(!args.length || args.length === 1 && args[0] === '--ar', usage)
  const lock = join(run, 'mission.lock')
  writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 })
  try {
    const ctx = context(root, run, init && (args.length ? 'ar' : 'en'))
    apply(ctx, action, args)
    const board = ctx.view()
    const { state } = ctx
    if (init) {
      const dir = index(root, true)
      save(join(run, 'tasks.before-mission.json'), ctx.initial, true)
      save(join(run, 'tasks.json'), ctx.roadmap)
      save(join(dir, digest(run) + '.json'), { run })
    }
    save(join(run, 'mission.json'), { ...state, checksum: digest(state) }, init)
    try { save(join(run, 'board.json'), board) }
    catch { board.warning = 'Progress saved. Board cache unavailable. Regenerate the live overview.' }
    return { run, ...board }
  } finally { unlinkSync(lock) }
}
