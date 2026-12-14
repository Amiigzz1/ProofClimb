// Explicit private backup of the roadmap, checkpoint and attached proof. Never copy source trees.
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { ordered, pathParts, read } from './plan.mjs'
import { digest, loadState, need, pathsFor, progress } from './progress.mjs'
import { sourceSnapshot } from './run.mjs'

const max = 64 * 1024 * 1024
function destination(root, path) {
  const dest = join(realpathSync.native(dirname(resolve(path))), basename(resolve(path)))
  const rel = relative(root, dest)
  need((isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) &&
    !lstatSync(dest, {throwIfNoEntry:false}), 'Choose a new private destination outside the checkout')
  return dest
}
const names = state => [...new Set(state.records.flatMap(row => row.proof.map(p => p.path)))]
export function backup(root, run, file) {
  const state = loadState(read(run,'mission.json'))
  const roadmap = JSON.parse(read(run,'tasks.json').toString('utf8').replace(/^\uFEFF/, ''))
  const live = sourceSnapshot(root, pathsFor(roadmap), true)
  const board = progress(roadmap, ordered(roadmap), state, name => read(run,name), live)
  need(state.identity === digest(root) && board.status !== 'review' && board.done.length === state.records.length,
    'Reconcile source changes and stale proof before packing')
  let bytes = 0
  const files = names(state).map(name => {
    const data = read(run,name)
    bytes += data.length
    need(bytes < max, 'Use a private directory backup for large evidence')
    return [name, data.toString('base64')]
  })
  const body = { format: 1, roadmap, state, files }
  const key = digest(body)
  const data = JSON.stringify({ ...body, checksum:key })
  need(Buffer.byteLength(data) <= max, 'Bundle exceeds 64 MiB')
  writeFileSync(destination(root,file),data,{flag:'wx',mode:0o600})
  return { decision:'packed', digest:key, files:files.length, revision:live.revision, active:board.active }
}
export function restore(root, newDir, file, expected) {
  const run = destination(root,newDir)
  const stat = lstatSync(file)
  need(stat.isFile() && stat.size <= max, 'Choose a regular private backup')
  const { checksum, ...body } = JSON.parse(readFileSync(file,'utf8'))
  need(checksum === expected && checksum === digest(body) && body.format === 1, 'Backup digest mismatch')
  const { state, roadmap, files } = body
  const rows = ordered(roadmap)
  const all = pathsFor(roadmap)
  const live = sourceSnapshot(root, all, true)
  need(live.revision === state.snapshot.revision && digest(live.files) === digest(state.snapshot.files),
    'Selected files differ. Restore the matching working copy separately.')
  const entries = new Map(files.map(([name,value]) => {
    pathParts(name)
    return [name,Buffer.from(value,'base64')]
  }))
  need(entries.size === files.length && digest([...entries.keys()]) === digest(names(state)), 'Unexpected backup entry')
  const board = progress(roadmap, rows, state, name => entries.get(name), live)
  need(board.status !== 'review' && board.done.length === state.records.length, 'Review the original evidence')
  state.identity = digest(root)
  state.snapshot = live
  state.anchor = live.revision
  state.approval = null
  state.handoff = state.active ?? state.handoff ?? null
  state.active = null
  state.paused = false
  state.events.push({ action:'restore', at:new Date().toISOString(), revision:live.revision, digest:checksum })
  mkdirSync(run, {mode:0o700})
  for (const [name,bytes] of entries) {
    const target = join(run,name)
    mkdirSync(dirname(target),{recursive:true,mode:0o700})
    writeFileSync(target,bytes,{flag:'wx',mode:0o600})
  }
  return { run, state, roadmap }
}
