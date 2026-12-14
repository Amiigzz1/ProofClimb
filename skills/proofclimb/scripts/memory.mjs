#!/usr/bin/env node
// Explicit opt-in project records. Keep the evidence and every snapshot outside the checkout.
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, realpathSync, mkdirSync, writeFileSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { pathParts, read } from './plan.mjs'
import { sourceSnapshot } from './run.mjs'

const kinds = ['architecture','relationship','rule','decision','evidence','scenario','experiment','issue','recovery']
const hash = data => createHash('sha256').update(data).digest('hex')
const parse = bytes => JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''))
const label = x => typeof x === 'string' && x.trim() === x && x.length > 0
const id = x => label(x) && /^[a-zA-Z0-9_-]{1,80}$/.test(x)
function need(ok, message) {
  if (!ok) throw new Error(message)
}
function verifyList(list, min, check) {
  need(Array.isArray(list) && list.length >= min && list.every(check) && new Set(list).size === list.length,
    'Expected distinct paths or identifiers')
}
function validate(note) {
  need(note && typeof note === 'object' && !Array.isArray(note) && id(note.id) && kinds.includes(note.kind) &&
    label(note.summary) && note.summary.length <= 1500, 'Supply a note ID, kind and concise sanitized summary')
  for (const key of Object.keys(note))
    need(['id','kind','summary','sources','evidence','after','expires'].includes(key), 'Unexpected note field ' + key)
  verifyList(note.sources,1,pathParts)
  verifyList(note.evidence,1,name => pathParts(name)[0] === 'evidence')
  verifyList(note.after ?? [],0,id)
  if (note.expires !== undefined) need(label(note.expires) && note.expires.endsWith('Z') &&
    Number.isFinite(Date.parse(note.expires)), 'Use a UTC expiry')
}

function history(root, store) {
  for (const dir of [root,store]) need(lstatSync(dir).isDirectory(),'Use real directories for the checkout and private store')
  const checkout = realpathSync(root)
  const rel = relative(checkout, realpathSync(store))
  need(isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep), 'Keep the store outside the project')
  const identity = hash(checkout)
  const folder = join(store, 'snapshots')
  let parent = null, version = 0, notes = []
  if (lstatSync(folder, {throwIfNoEntry:false})) {
    need(lstatSync(folder).isDirectory(),'Expected a regular snapshots directory')
    const names = readdirSync(folder).filter(f => f.endsWith('.json'))
    for (let i=1; i<=names.length; i++) {
      const entry = parse(read(store, 'snapshots/' + i + '.json'))
      const { digest, ...body } = entry
      need(body.identity === identity && body.version === i && body.parent === parent &&
        digest === hash(JSON.stringify(body)), 'Different checkout, missing snapshot or changed memory at version ' + i)
      parent = digest
      version = i
      notes = body.notes
    }
  }
  return { identity, version, parent, notes, folder }
}

function capture(root, store, note, context, parents) {
  const snap = sourceSnapshot(root, note.sources)
  need(snap.files.every(f => f.hash), 'Missing source in ' + note.id)
  const evidence = note.evidence.map(name => hash(read(store,name)))
  const data = { note, context, sources: snap.files, evidence, parents }
  return { ...data, signature: hash(JSON.stringify(data)) }
}

// Bind an explicit review to the old finding and the exact inputs rechecked.
function revalidationBasis(previous, {note,context,sources,evidence,parents}) {
  return hash(JSON.stringify([previous.signature,context,sources,note.evidence,evidence,parents]))
}

function recheck(previous, next, revalidate) {
  const basis = previous && revalidationBasis(previous,next)
  if (revalidate !== undefined) {
    need(previous && revalidate && typeof revalidate === 'object' && !Array.isArray(revalidate) &&
      Object.keys(revalidate).length === 2 && label(revalidate.reason) && revalidate.reason.length <= 1500 &&
      revalidate.basis === basis,
      'Provide the current revalidation basis and a concise reason for ' + next.note.id)
    // Preserve the reason in the immutable snapshot, outside the reusable note.
    next.revalidate = revalidate
    return
  }
  if (!previous) return
  const expired = previous.note.expires && Date.parse(previous.note.expires) <= Date.now()
  if (!expired && revalidationBasis(previous,previous) === basis) return
  const priorHashes = new Set(previous.evidence)
  need(next.evidence.some(digest=>!priorHashes.has(digest)),
    'Refresh evidence for stale note ' + next.note.id + ' or supply a revalidation reason with basis ' + basis)
}

// Topologically visit referenced records even when an update arrives in a different order.
function ordered(entries) {
  const out = new Map(), stack = new Set()
  function visit(key) {
    if (out.has(key)) return
    const entry = entries.get(key)
    need(entry && !stack.has(key),'Missing or cyclic note dependency ' + key)
    stack.add(key)
    for (const dep of entry.note.after ?? []) visit(dep)
    stack.delete(key)
    out.set(key,entry)
  }
  for (const key of entries.keys()) visit(key)
  return [...out.values()]
}

function inspect(root,store,notes,context) {
  const fresh = [], stale = [], current = new Map()
  for (const entry of notes) {
    const { note } = entry
    const reasons = []
    if (entry.context !== context) reasons.push('Environment or configuration changed')
    if (note.expires && Date.parse(note.expires) <= Date.now()) reasons.push('Expired')
    const parents = (note.after ?? []).map(dep=>current.get(dep))
    for (const [i,dep] of (note.after ?? []).entries()) {
      if (parents[i] !== entry.parents[i]) reasons.push('Recheck prerequisite ' + dep)
    }
    let sources
    try {
      sources = sourceSnapshot(root,note.sources,true).files
      for (const [i,f] of sources.entries()) if (entry.sources[i].hash !== f.hash)
        reasons.push('Changed source ' + f.path)
    } catch { reasons.push('Source unavailable') }
    const evidence = []
    for (const [i,name] of note.evidence.entries()) {
      try {
        evidence[i] = hash(read(store,name))
        if (evidence[i] === entry.evidence[i]) continue
      } catch {}
      reasons.push('Changed or unavailable evidence ' + name)
    }
    if (reasons.length) {
      const row = { ...note, reasons }
      if (parents.every(Boolean) && sources?.every(f=>f.hash) && note.evidence.every((_,i)=>evidence[i]))
        row.revalidationBasis = revalidationBasis(entry,{note,context,sources,evidence,parents})
      stale.push(row)
    } else {
      current.set(note.id,entry.signature)
      fresh.push(note)
    }
  }
  return { decision: stale.length ? 'pending' : 'current', context, fresh, stale,
    note: 'Only tracked sources, supplied context and evidence were compared. Check new consumers and unresolved assumptions.' }
}

export function memory(action,root,store,context) {
  need(['save','recall'].includes(action) && root && store && label(context), 'Usage: memory save|recall ROOT STORE CONTEXT')
  root = resolve(root)
  store = resolve(store)
  const h = history(root,store)
  if (action === 'recall') {
    need(h.version,'No project records saved yet')
    return { ...inspect(root,store,h.notes,context), version:h.version }
  }
  const input = parse(read(store,'notes.json'))
  need(Array.isArray(input.notes) && input.notes.length && Object.keys(input).length === 1,'Supply a notes array in STORE/notes.json')
  const previous = new Map(h.notes.map(x => [x.note.id,x]))
  const entries = new Map(previous), changed = new Set()
  for (const {revalidate,...note} of input.notes) {
    validate(note)
    need(!changed.has(note.id),'Duplicate note ' + note.id)
    changed.add(note.id)
    entries.set(note.id,{note,revalidate})
  }
  for (const {note,revalidate} of ordered(entries)) {
    if (!changed.has(note.id)) continue
    const next = capture(root,store,note,context,(note.after ?? []).map(dep => entries.get(dep).signature))
    recheck(previous.get(note.id),next,revalidate)
    entries.set(note.id,next)
  }
  const notes = ordered(entries)
  const result = inspect(root,store,notes,context)
  need(!result.stale.some(n => changed.has(n.id)), 'Refresh expired or stale prerequisites before saving dependent notes')
  const version = h.version + 1
  const body = { version, identity:h.identity, parent:h.parent, notes }
  if (!h.version) mkdirSync(h.folder,{recursive:true, mode:0o700})
  const snapshot = { ...body, digest:hash(JSON.stringify(body)) }
  writeFileSync(join(h.folder,version + '.json'),JSON.stringify(snapshot,null,2) + '\n',{flag:'wx',mode:0o600})
  return { ...result, saved:[...changed], version }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    need(process.argv.length === 6,'Usage: memory save|recall ROOT STORE CONTEXT')
    const result = memory(...process.argv.slice(2))
    console.log(JSON.stringify(result,null,2))
    if (result.decision === 'pending') process.exitCode = 2
  } catch (error) {
    console.log(JSON.stringify({ decision:'pending', reason:error.message }))
    process.exitCode = 2
  }
}
