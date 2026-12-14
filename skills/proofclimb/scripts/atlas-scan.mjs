import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, opendirSync,
  readSync, realpathSync, renameSync, unlinkSync, writeFileSync
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { exclude, generated, sensitive, textFile } from './research.mjs'

export const digest = value => createHash('sha256').update(value).digest('hex')
export function need(ok, message) {
  if (!ok) throw new Error(message)
}
const stat = file => lstatSync(file, { throwIfNoEntry: false })

// Reject links and files replaced or modified between discovery and read.
function checkedRead(path, before) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  function verify() {
    const current = fstatSync(fd)
    need(current.isFile() && current.nlink === 1 && current.dev === before.dev &&
      current.ino === before.ino && current.size === before.size &&
      current.mtimeMs === before.mtimeMs && current.ctimeMs === before.ctimeMs, 'File changed during scan')
  }
  try {
    verify()
    const data = Buffer.alloc(before.size)
    for (let offset = 0; offset < data.length;) {
      const size = readSync(fd, data, offset, data.length - offset)
      need(size, 'Incomplete source read')
      offset += size
    }
    verify()
    return data
  } finally { closeSync(fd) }
}

export function locations(root, store, create) {
  need(stat(root)?.isDirectory() && store, 'Select a regular project root and a private store')
  root = realpathSync.native(root)
  store = resolve(store)
  const existing = stat(store)
  need(existing ? existing.isDirectory() : create, 'Select a regular store directory or build a new index')
  const parent = realpathSync.native(dirname(store))
  store = existing ? realpathSync.native(store) : join(parent, basename(store))
  const rel = relative(root, store)
  need(isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep), 'Keep STORE outside the checkout')
  if (!existing) mkdirSync(store, { mode: 0o700 })
  return { root, identity: digest(root), store }
}

const cacheBudget = 128 * 1024 * 1024
export function readIndex(dir, identity, required) {
  const file = join(dir, 'atlas.json')
  const before = stat(file)
  if (!before && !required) return null
  need(before?.isFile() && before.nlink === 1 && before.size <= cacheBudget, 'Expected a private atlas.json')
  const { checksum, snapshot } = JSON.parse(checkedRead(file, before))
  need(snapshot?.format === 1 && digest(JSON.stringify(snapshot)) === checksum,
    'Invalid atlas checkpoint. Build in a fresh private store.')
  need(snapshot.identity === identity, 'Different checkout. Choose a separate store.')
  return snapshot
}
export function buildLocked(store, work) {
  const lock = join(store, 'atlas.lock')
  writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 })
  try {
    const { snapshot, report } = work()
    const data = JSON.stringify(snapshot)
    need(Buffer.byteLength(data) + 128 <= cacheBudget, 'Index exceeds 128 MiB. Narrow ROOT or reduce --max-records.')
    const target = join(store, 'atlas.json')
    const temp = join(store, '.atlas-' + randomUUID())
    writeFileSync(temp, '{"checksum":"' + digest(data) + '","snapshot":' + data + '}', { flag: 'wx', mode: 0o600 })
    try { renameSync(temp, target) }
    finally { if (stat(temp)) unlinkSync(temp) }
    return report
  } finally { unlinkSync(lock) }
}

export const defaults = {
  maxFiles: 100000, maxEntries: 300000, maxDepth: 64, maxFileBytes: 4 * 1024 * 1024,
  maxBytes: 512 * 1024 * 1024, maxRecords: 300000
}

export function scanAtlas(root, limits, visit) {
  const scanned = { entries: 0, directories: 0, files: 0, bytes: 0 }
  const skipped = { excluded: 0, links: 0, binary: 0, oversized: 0, generated: 0, unreadable: 0 }
  const reached = new Set()
  const revision = createHash('sha256')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const queue = [{ folder: '', depth: 0 }]
  traversal: for (const { folder, depth } of queue) {
    const dir = join(root, folder)
    const names = []
    try {
      if (!lstatSync(dir).isDirectory() || relative(root, realpathSync.native(dir)) !== folder.split('/').join(sep)) {
        skipped.links++
        continue
      }
      const handle = opendirSync(dir)
      try {
        scanned.directories++
        let entry
        while ((entry = handle.readSync())) {
          if (scanned.entries >= limits.maxEntries) {
            reached.add('maxEntries')
            break
          }
          scanned.entries++
          names.push(entry.name)
        }
      } finally { handle.closeSync() }
    } catch {
      need(folder, 'Unreadable project root')
      skipped.unreadable++
      continue
    }
    for (const name of names.sort()) {
      if (name.startsWith('.') || /[\\:\x00-\x1f]/.test(name) || sensitive.test(name) || exclude.test(name) || generated.test(name)) {
        skipped.excluded++
        continue
      }
      const file = folder ? folder + '/' + name : name
      const absolute = join(dir, name)
      let data
      try {
        const info = lstatSync(absolute)
        if (info.isDirectory()) {
          if (depth >= limits.maxDepth) reached.add('maxDepth')
          else queue.push({ folder: file, depth: depth + 1 })
          continue
        }
        if (!info.isFile() || info.nlink !== 1) {
          skipped.links++
          continue
        }
        if (!textFile.test(name)) {
          skipped.excluded++
          continue
        }
        if (info.size > limits.maxFileBytes) {
          skipped.oversized++
          continue
        }
        if (scanned.files >= limits.maxFiles || scanned.bytes + info.size > limits.maxBytes) {
          reached.add(scanned.files >= limits.maxFiles ? 'maxFiles' : 'maxBytes')
          break traversal
        }
        data = checkedRead(absolute, info)
        scanned.bytes += data.length
      } catch {
        skipped.unreadable++
        continue
      }
      let source
      try { source = decoder.decode(data) }
      catch { skipped.binary++; continue }
      if (/[\x00-\x08\x0b\x0e-\x1f]/.test(source)) {
        skipped.binary++
        continue
      }
      if (/(?:@generated|auto[- ]generated|code generated .*do not edit)/i.test(source.slice(0, 300))) {
        skipped.generated++
        continue
      }
      const hash = digest(data)
      revision.update(JSON.stringify([file, hash]))
      scanned.files++
      visit({ file, hash, bytes: data.length }, source)
    }
    if (reached.has('maxEntries')) break
  }
  return { revision: revision.digest('hex'), scanned, skipped, reached: [...reached] }
}
