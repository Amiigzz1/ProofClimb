#!/usr/bin/env node
// Opt-in, bounded execution. Copies are for isolation of mistakes, not a security sandbox.
import { spawn } from 'node:child_process'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { inspect, acceptWave } from './mission.mjs'
import { sourceSnapshot } from './run.mjs'
import { checkResult, envelope, inputs, scopeOf, validateGate } from './contract.mjs'
import { digest, differences, need } from './progress.mjs'
import { sensitive } from './research.mjs'

const usage = 'fleet pins MODULES | fleet preview ROOT RUN | fleet simulate|run ROOT RUN MODULES [--parallel 1..8] [--limit 1..100] [--timeout 1..300]'
const worker = fileURLToPath(new URL('./fleet-worker.mjs', import.meta.url))
const exists = file => lstatSync(file, { throwIfNoEntry: false })
const pathKey = path => path.normalize().toLowerCase()
const checkPath = name => need(name.split('/').every(part => !sensitive.test(part) &&
  !['.git', '.svn', '.hg'].includes(part.toLowerCase())), 'Exclude sensitive inputs and repository metadata')

function pins(dir) {
  need(dir && exists(dir)?.isDirectory(), usage)
  return Object.fromEntries(readdirSync(dir).filter(f => /^[a-zA-Z0-9_-]{1,96}\.mjs$/.test(f)).sort().map(f => {
    const file = join(dir, f)
    need(exists(file).isFile(), 'Use regular, trusted adapter files')
    return [f.slice(0, -4), digest(readFileSync(file))]
  }))
}

// Plan independent jobs only. Unknown reads conservatively cover the whole tracked set.
export function selectWave(board, width) {
  if (board.status !== 'running') return []
  const all = [...new Set([...board.inputs, ...board.tasks.flatMap(t => [...(t.reads ?? []), ...t.writes])])]
  need(new Set(all.map(pathKey)).size === all.length, 'Resolve ambiguous tracked paths')
  const rows = new Map(board.tasks.map(t => [t.id, t]))
  const tasks = [], touched = new Set(), writes = new Set(), agents = new Set()
  for (const id of [board.active, ...board.ready]) {
    const task = rows.get(id)
    if (!task.gate?.programs) {
      if (!tasks.length) return []
      continue
    }
    const files = inputs(task, all)
    need(files.length, 'Declare the inputs or outputs for ' + id)
    files.forEach(checkPath)
    const actors = validateGate(task.gate)
    if (files.some(f => writes.has(f)) || task.writes.some(f => touched.has(f)) ||
      actors.some(a => agents.has(a.toLowerCase()))) continue
    tasks.push({ task, files })
    files.forEach(f => touched.add(f))
    task.writes.forEach(f => writes.add(f))
    actors.forEach(a => agents.add(a.toLowerCase()))
    if (tasks.length === width) break
  }
  return tasks
}

function invoke(program, cwd, job, timeout) {
  return new Promise((resolve, reject) => {
    const env = Object.fromEntries(['SystemRoot','PATH','TEMP','TMP','TMPDIR','LANG'].filter(k => process.env[k]).map(k => [k, process.env[k]]))
    const child = spawn(process.execPath, [worker, program], { cwd, windowsHide: true, env, stdio: ['pipe','pipe','ignore'] })
    const chunks = []
    let size = 0, problem
    function stop(message) {
      problem = message
      child.kill('SIGKILL')
    }
    const timer = setTimeout(() => stop('Worker timeout'), timeout * 1000)
    child.on('error', e => { clearTimeout(timer); reject(e) })
    child.stdin.on('error', () => {})
    child.stdin.end(JSON.stringify(job))
    child.stdout.on('data', chunk => {
      size += chunk.length
      if (size > 1024 * 1024) stop('Worker result exceeded 1 MiB')
      else chunks.push(chunk)
    })
    child.on('close', code => {
      clearTimeout(timer)
      if (problem || code !== 0) return reject(new Error(problem ?? 'Worker failed'))
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) }
      catch { reject(new Error('Expected exactly one JSON worker result')) }
    })
  })
}

function copyFiles(origin, dir, snap) {
  mkdirSync(dir, { mode: 0o700 })
  for (const { path, hash } of snap.files) {
    const target = join(dir, path)
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
    if (!hash) continue
    const bytes = readFileSync(join(origin, path))
    need(digest(bytes) === hash, 'Input changed during staging')
    writeFileSync(target, bytes, { flag: 'wx', mode: 0o600 })
  }
}
function examine(dir, files) {
  const allowed = new Set(files)
  function walk(base) {
    for (const item of readdirSync(join(dir, base), { withFileTypes: true })) {
      const file = base ? base + '/' + item.name : item.name
      if (item.isDirectory()) walk(file)
      else need(item.isFile() && allowed.has(file) && lstatSync(join(dir, file)).nlink === 1,
        'Undeclared or linked output in worker copy')
    }
  }
  walk('')
  return sourceSnapshot(dir, files, true)
}

async function execute(root, wave, modules, { task, files }, timeout, stillActive) {
  const dir = join(wave, 'task-' + task.id)
  mkdirSync(dir)
  const authorDir = join(dir, 'candidate')
  const before = sourceSnapshot(root, files, true)
  need(scopeOf(task, before) === task.scope, 'Inputs changed before worker invocation')
  copyFiles(root, authorDir, before)
  const results = [], actors = validateGate(task.gate)
  let after, changed
  for (const [index, actor] of actors.entries()) {
    need(stillActive(), 'Mission interrupted before worker launch')
    const file = join(modules, actor + '.mjs')
    need(exists(file)?.isFile(), 'Missing reviewed module for ' + actor)
    const bytes = readFileSync(file)
    const pin = digest(bytes)
    need(pin === task.gate.programs[actor], 'Program changed for ' + actor)
    const program = join(dir, 'worker-' + index + '.mjs')
    writeFileSync(program, bytes, { flag: 'wx', mode: 0o600 })
    const cwd = index ? join(dir, 'review-' + index) : authorDir
    if (index) copyFiles(authorDir, cwd, after)
    const job = { task: task.id, role: index ? 'reviewer' : 'author', files, writes: index ? [] : task.writes,
      checks: task.gate.checks.map(({ id, layer }) => ({ id, layer })) }
    const result = await invoke(program, cwd, job, timeout)
    const observed = examine(cwd, files)
    if (!index) {
      after = observed
      changed = differences(before, after)
      need(changed.every(f => task.writes.includes(f)), 'Worker modified a read-only input')
      need(after.files.every(f => f.hash || !changed.includes(f.path)), 'Deletion is outside automated scope')
      need(task.kind !== 'implement' || changed.length || task.observed, 'Implementation produced no change')
    } else need(observed.revision === after.revision, 'Reviewer modified the candidate')
    checkResult(task.gate, result)
    results.push(envelope(task, scopeOf(task, after), actor, result, pin))
  }
  const reports = results.map((data, index) => {
    const name = 'report-' + index + '.json'
    writeFileSync(join(dir, name), JSON.stringify(data, null, 2), { flag: 'wx', mode: 0o600 })
    return wave.split(/[\\/]/).at(-1) + '/task-' + task.id + '/' + name
  })
  return { id: task.id, changed, scope: scopeOf(task, after), reports }
}

export async function fleet(action, root, run, modules, ...args) {
  if (action === 'pins') {
    need(!run, usage)
    return pins(root)
  }
  need(['preview','simulate','run'].includes(action) && root && run && args.length % 2 === 0, usage)
  const options = { parallel: 3, limit: 12, timeout: 30 }
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i].slice(2), n = Number(args[i + 1])
    need(args[i].startsWith('--') && Object.hasOwn(options, key) && Number.isInteger(n) && n >= 1 &&
      n <= ({ parallel: 8, limit: 100, timeout: 300 })[key], usage)
    options[key] = n
  }
  const board = inspect(root, run)
  if (action === 'preview') return { status: board.status, wave: selectWave(board, options.parallel)
    .map(({task, files}) => ({ id: task.id, files, writes: task.writes, actors: validateGate(task.gate) })) }
  const lock = join(board.run,'fleet.lock')
  writeFileSync(lock,String(process.pid),{flag:'wx',mode:0o600})
  try { return await runWaves(action,root,board.run,modules,options,board) }
  finally { unlinkSync(lock) }
}

async function runWaves(action,root,run,modules,options,board) {
  root = realpathSync.native(root)
  const waves = []
  let remaining = options.limit
  while (remaining) {
    const selection = selectWave(board, Math.min(options.parallel, remaining))
    if (!selection.length) break
    need(modules && exists(modules)?.isDirectory(), usage)
    const dir = mkdtempSync(join(run, 'wave-'))
    const stillActive = () => {
      const current = inspect(root, run)
      return current.status === 'running' && current.sequence === board.sequence &&
        current.revision === board.revision && current.planHash === board.planHash
    }
    const batch = await Promise.all(selection.map(async member => {
      try { return await execute(root, dir, modules, member, options.timeout, stillActive) }
      catch (error) { return { id: member.task.id, reason: error.message } }
    }))
    waves.push(batch)
    if (action === 'simulate') break
    board = acceptWave(root, run, board, dir, batch)
    remaining -= batch.length
  }
  return { status: board.status, active: board.active, done: board.done, blocked: board.blocked, waves,
    ...(board.status === 'ready' ? { next:'Inspect changed evidence. Use mission continue ROOT RUN to reopen the eligible task.' } : {}),
    decision: waves.some(batch => batch.some(t => t.reason)) ? 'failed' :
      action === 'simulate' && waves.length ? 'simulated' : board.complete ? 'complete' : 'pending' }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2)
    if (!args.length || args[0] === 'help') console.log(usage)
    else {
      const report = await fleet(...args)
      console.log(JSON.stringify(report, null, 2))
      if (report.decision === 'failed') process.exitCode = 1
      else if (report.decision === 'pending') process.exitCode = 2
    }
  } catch (error) {
    console.log(JSON.stringify({ decision: 'pending', reason: error.message }))
    process.exitCode = 2
  }
}
