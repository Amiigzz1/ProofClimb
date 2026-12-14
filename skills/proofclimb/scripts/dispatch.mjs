#!/usr/bin/env node
// Model the remaining work without reserving agents, advancing a mission or reading worker programs.
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { inspect } from './mission.mjs'
import { selectWave } from './fleet.mjs'
import { audit, inputs } from './contract.mjs'
import { read } from './plan.mjs'
import { differences, digest, loadState, need, pathsFor } from './progress.mjs'

const usage = 'dispatch ROOT RUN [--parallel 1..8] [--task ID] [--link ID OTHER]... [--ar]'

function options(args) {
  const flags = new Set(), links = []
  let width = 3, focus
  while (args.length) {
    const flag = args.shift()
    need(flag === '--link' || !flags.has(flag), usage)
    flags.add(flag)
    if (flag === '--link') links.push([args.shift(), args.shift()])
    else if (flag === '--parallel') {
      need(/^[1-8]$/.test(args[0]), usage)
      width = Number(args.shift())
    } else if (flag === '--task') {
      focus = args.shift()
      need(focus && !focus.startsWith('--'), usage)
    } else need(flag === '--ar', usage)
  }
  return { width, links, focus, ar: flags.has('--ar') }
}

// Case and normalization aliases, or creating a file where a directory is needed,
// cannot safely become two different outputs, even on separate waves.
function validatePaths(paths) {
  const names = new Set(paths.map(path => path.normalize().toLowerCase()))
  need(names.size === paths.length, 'Resolve aliases between tracked paths')
  for (const path of names) {
    for (let slash = path.indexOf('/'); slash >= 0; slash = path.indexOf('/', slash + 1))
      need(!names.has(path.slice(0, slash)), 'Tracked file conflicts with a parent directory')
  }
}

function conflict(task, assigned) {
  for (const other of assigned) {
    const file = task.writes.find(p => other.files.has(p)) ?? other.writes.find(p => task.files.has(p))
    if (file) return { with: other.id, file }
    const actor = task.actors.find(a => other.actors.includes(a))
    if (actor) return { with: other.id, actor }
  }
}

function assignments(task) {
  return [
    { role: 'author', actor: task.gate?.author ?? null, writes: task.writes },
    ...(task.reviewers ?? []).map(actor => ({ role: 'reviewer', actor, writes: [] }))
  ]
}

// Tasks are already topologically sorted by the mission reader. Distances are in
// tasks (unit cost). Keep blocked subtrees out of the conditional critical path.
function forecast(rows, width, active, partial) {
  const pending = new Map(rows.filter(t => !t.done && !t.held).map(t => [t.id, t]))
  let longest
  for (const t of [...pending.values()].reverse()) {
    t.depth ??= 1
    if (!longest || t.depth >= longest.depth) longest = t
    for (const id of t.waiting) {
      const parent = pending.get(id)
      if (!parent.depth || parent.depth <= t.depth) {
        parent.depth = t.depth + 1
        parent.next = t.id
      }
    }
  }
  const criticalPath = []
  for (let t = longest; t; t = pending.get(t.next)) criticalPath.push(t.id)
  const ordered = [...pending.values()].sort((a, b) =>
    Number(b.id === active) - Number(a.id === active) || b.depth - a.depth || a.priority - b.priority)
  const waves = []
  while (pending.size) {
    const batch = []
    for (const t of ordered) {
      if (!pending.has(t.id) || t.waiting.some(id => pending.has(id))) continue
      const collision = conflict(t, batch)
      if (collision) {
        // Bound the explanation to the first encountered collision per task.
        t.deferred ??= { wave: waves.length + 1, ...collision }
        continue
      }
      batch.push(t)
      if (batch.length === width || (partial && t.id === active)) break
    }
    need(batch.length, 'Cannot forecast the remaining dependencies')
    waves.push(batch.map(t => t.id))
    for (const t of batch) {
      t.wave = waves.length
      pending.delete(t.id)
    }
  }
  return { waves, criticalPath }
}

function guidance(decision, holds, board, partial, ar) {
  const say = (en, arabic) => ar ? arabic : en
  if (holds.includes('writer')) return say('Wait for the mission writer, then inspect again.', 'انتظر انتهاء كتابة السجل ثم أعد الفحص.')
  if (board.paused) return say('Keep work paused until the user resumes it.', 'حافظ على التوقف حتى يطلب المستخدم الاستئناف.')
  if (board.status === 'review') return say('Reconcile changes and interrupted evidence before continuing.', 'راجع تغييرات الملفات والأدلة المنقطعة قبل الاستكمال.')
  if (!board.approved) return say('Review the scope and obtain consent to this plan before starting.', 'راجع النطاق واحصل على موافقة على هذه الخطة قبل البدء.')
  if (decision === 'complete') return say('Review final evidence and coverage limits.', 'راجع الأدلة النهائية وحدود التغطية.')
  if (board.status === 'ready') return say('Inspect stale results and reopen only the eligible work.', 'راجع الأدلة القديمة وأعد فتح العمل المؤهل فقط.')
  if (decision === 'hold') return say('Resolve the recorded blockers before scheduling more work.', 'عالج العوائق المسجلة قبل جدولة عمل جديد.')
  if (partial) return say('Preserve the checkpointed edits and inspect them before resuming the active task.', 'احتفظ بالتعديلات المحفوظة وافحصها قبل استكمال المهمة الجارية.')
  return say('Check the active assignment and its evidence before retrying. Refresh after every outcome.', 'راجع التكليف الجاري ودليله قبل إعادة المحاولة ثم حدّث التوقع بعد كل نتيجة.')
}

export function dispatch(root, run, ...args) {
  need(root && run, usage)
  const { width, links, focus, ar } = options(args)
  const board = inspect(root, run)
  const state = loadState(read(board.run, 'mission.json'))
  const roadmap = JSON.parse(read(board.run, 'tasks.json').toString('utf8').replace(/^\uFEFF/, ''))
  const basis = board.approved ? state.anchor : board.revision
  need(board.sequence === state.events.length && board.planHash === digest([state.identity, basis, roadmap]),
    'Mission changed during inspection. Retry.')
  const locks = ['mission.lock', 'fleet.lock'].filter(name =>
    lstatSync(join(board.run, name), { throwIfNoEntry: false }))
  const paths = pathsFor(board)
  validatePaths(paths)
  const evidence = audit(board)
  const reports = new Map(evidence.tasks.map(row => [row.id, row]))
  const blocks = new Map(state.blocks.map(block => [block.id, block.reason]))
  const rows = new Map()
  for (const task of board.tasks) {
    const { id, gate } = task
    const waiting = task.after.filter(dep => !rows.get(dep).done)
    const blockers = []
    if (blocks.has(id)) blockers.push({ kind: 'block', reason: blocks.get(id) })
    for (const question of task.decisions ?? []) blockers.push({ kind: 'decision', question })
    if (task.expires && Date.parse(task.expires) <= Date.now()) blockers.push({ kind: 'expired', at: task.expires })
    const upstream = waiting.filter(dep => rows.get(dep).held)
    const held = Boolean(blockers.length || upstream.length)
    const files = new Set(inputs(task, paths))
    const actors = gate ? [gate.author, ...gate.reviewers].map(a => a.toLowerCase()) : []
    rows.set(id, { id, waiting, blockers, upstream, held, done: task.state === 'done',
      writes: task.writes, priority: task.priority, files, actors, related: new Set() })
  }
  need(!focus || rows.has(focus), 'Select a task on this mission')
  for (const [from, to] of links) {
    need(rows.has(from) && rows.has(to) && from !== to, 'Link two different tasks on this mission')
    rows.get(from).related.add(to)
    rows.get(to).related.add(from)
  }
  const interrupted = state.active ?? state.handoff
  const partial = interrupted ? differences(interrupted.start, state.snapshot) : []
  const holds = []
  if (locks.length) holds.push('writer')
  if (!board.approved) holds.push('awaiting_approval')
  if (board.paused) holds.push('paused')
  if (['review','blocked','ready'].includes(board.status)) holds.push(board.status)
  const decision = holds.length ? 'hold' : board.complete ? 'complete' : 'forecast'
  const active = decision === 'forecast' ? board.active : null
  const plan = forecast([...rows.values()], width, board.active, partial.length)
  const fleetPreview = active && !partial.length ? selectWave(board, width).map(item => item.task.id) : []
  const invalidated = board.tasks.filter(t => t.state !== 'done' && t.evidence).map(t => t.id)
  const briefs = board.tasks.filter(t => !focus || focus === t.id).map(t => {
    const row = rows.get(t.id)
    const report = reports.get(t.id)
    return { id: t.id, state: t.state, kind: t.kind, phase: t.phase, wave: row.wave ?? null,
      pathLength: row.depth ?? null, deferred: row.deferred, after: t.after, waiting: row.waiting,
      blockedBy: row.upstream, blockers: row.blockers, related: [...row.related],
      acceptance: t.accept, check: t.check, recovery: t.rollback,
      mode: t.gate?.programs ? 'pinned' : 'host', assignments: assignments(t),
      files: [...row.files], writes: row.writes, readsAll: t.reads === undefined,
      checks: (t.gate?.checks ?? []).map(({ id, layer, area }) => ({ id, layer, area })),
      assurance: report.assurance, matched: report.matched, historical: report.historical,
      evidence: t.evidence ?? [], reasons: t.reasons }
  })
  const last = state.records.at(-1)
  return { decision, advisory: true, status: board.status, objective: board.objective, approved: board.approved,
    planHash: board.planHash, sequence: board.sequence, revision: board.revision, holds, locks,
    resume: { active, recordedTask: interrupted?.id ?? null, checkpoint: board.checkpoint,
      partial, changed: board.changed, lastEvent: board.lastEvent, lastEvidence: last ? {
        id: last.id, revision: last.revision, paths: last.proof.map(p => p.path),
        retained: board.done.includes(last.id)
      } : null, guidance: guidance(decision, holds, board, partial.length, ar) },
    evidence: { done: board.done, invalidated, historical: evidence.historical, attachments: evidence.attachments,
      models: evidence.models, declared: evidence.declared, matched: evidence.matched },
    parallel: width, ...plan, fleetPreview,
    withheld: [...rows.values()].filter(t => t.held).map(t => t.id), briefs }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(dispatch(...process.argv.slice(2)), null, 2))
  } catch (error) {
    console.log(JSON.stringify({ decision: 'pending', reason: error.message }))
    process.exitCode = 2
  }
}
