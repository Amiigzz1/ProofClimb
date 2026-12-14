#!/usr/bin/env node
// Reviewed project lessons. A recommendation is never an execution grant.
import { randomUUID } from 'node:crypto'
import { lstatSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { memory } from './memory.mjs'
import { inspect } from './mission.mjs'
import { pathParts, read } from './plan.mjs'
import { digest, loadState, need } from './progress.mjs'
import { sourceSnapshot } from './run.mjs'

export const usage = [
  'journal suggest ROOT STORE CONTEXT RUN | add ROOT STORE CONTEXT [RUN] | recall ROOT STORE CONTEXT [QUERY]',
  'journal review ROOT STORE CONTEXT ID BASIS accept|reject REASON [POLICY_REF]',
  'journal export|inspect ROOT STORE CONTEXT BUNDLE | import ROOT STORE CONTEXT BUNDLE BASIS',
  'Use a private directory outside the project. Review proposals before reuse. BUNDLE is a filename under STORE.'
].join('\n')
const name = 'journal.json'
const kinds = ['lesson', 'failure', 'blocker', 'success', 'decision']
const stat = path => lstatSync(path, { throwIfNoEntry: false })
const id = key => typeof key === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(key)
const sha = key => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key)
const now = () => new Date().toISOString()
const earliest = (...dates) => dates.filter(Boolean).sort((a,b) => Date.parse(a) - Date.parse(b))[0]
const label = value => typeof value === 'string' && value.trim() === value &&
  value.length <= 600 && /[\p{L}\p{N}]/u.test(value) && !/[\u0000-\u001f\u007f]/.test(value)
// Reject common accidental disclosures. A person must also review the selected wording.
const clean = value => label(value) && !/https?:\/\/|[a-z]:[\\/]|(?:^|\s)\/[\w.-]+\/|[\w.+-]+@[\w.-]+|(?:token|secret|api[_ -]?key|password)\s*[:=]|-----BEGIN|bearer\s+\S+/i.test(value)
const fields = (entry, allowed) => need(entry && typeof entry === 'object' && !Array.isArray(entry) &&
  Object.keys(entry).every(key => allowed.includes(key)), 'Unexpected journal fields')
const array = values => need(Array.isArray(values) && values.length && new Set(values).size === values.length,
  'Supply a nonempty list with distinct values')

function directory(path, root) {
  need(path && stat(path)?.isDirectory(), 'Use existing regular directories')
  const dir = realpathSync.native(path)
  if (root) {
    const d = relative(root, dir)
    need(isAbsolute(d) || d === '..' || d.startsWith('..' + sep), 'Keep journal records outside the project')
  }
  return dir
}
function bytes(dir, file) {
  const data = read(dir, file)
  need(stat(join(dir, file)).nlink === 1, 'Keep private records in unlinked files')
  return data
}
const parse = (dir, file) => JSON.parse(bytes(dir, file).toString('utf8').replace(/^\uFEFF/, ''))
function entries(input) {
  fields(input, ['entries'])
  need(Array.isArray(input.entries), 'Supply journal entries')
  array(input.entries.map(e => e.id))
  need(input.entries.every(e => id(e.id)), 'Use distinct readable IDs')
  return input.entries
}
function validate({ id: key, kind, topic, summary, practice, expires }) {
  need(id(key) && kinds.includes(kind) && clean(topic) && topic.length <= 100 && clean(summary) && clean(practice),
    'Supply an ID, kind, topic, sanitized observation and suggested check')
  if (expires !== undefined) {
    need(label(expires) && Number.isFinite(Date.parse(expires)) &&
      new Date(expires).toISOString() === expires.replace(/(\d\d:\d\d:\d\d)Z$/, '$1.000Z') &&
      Date.parse(expires) > Date.now(), 'Expired or invalid UTC deadline')
  }
}
function open(store, identity, create) {
  if (create && !stat(join(store, name))) return []
  const { checksum, ...data } = parse(store, name)
  need(data.version === 1 && data.identity === identity && checksum === digest(data),
    'Different checkout or damaged journal. Use a verified backup or transfer bundle.')
  return entries({ entries: data.entries })
}
function save(store, identity, entries) {
  const data = { version: 1, identity, entries }
  const temporary = join(store, 'draft-' + randomUUID())
  writeFileSync(temporary, JSON.stringify({ ...data, checksum: digest(data) }, null, 2) + '\n',
    { flag: 'wx', mode: 0o600 })
  try { renameSync(temporary, join(store, name)) }
  finally { if (stat(temporary)) unlinkSync(temporary) }
}

// Cache per invocation, including dependencies common to several proposals.
function inputs(root, store, context) {
  const missions = new Map(), hashes = new Map()
  let notes
  function sources(paths) {
    array(paths)
    for (const path of paths) {
      const parts = pathParts(path)
      need(!parts.some(p => /^(?:\.git$|\.env\b|credentials\b|secrets?\b)|\.(?:pem|key|pfx)$/i.test(p)),
        'Choose ordinary project sources')
      if (!hashes.has(path)) hashes.set(path, sourceSnapshot(root, [path]).files[0].hash)
    }
    return [...paths].sort().map(path => ({ path, hash: hashes.get(path) }))
  }
  function proof(files) {
    array(files)
    return files.map(path => {
      need(pathParts(path)[0] === 'evidence', 'Place local proof under STORE/evidence/')
      const data = bytes(store, path)
      need(data.toString('utf8').trim(), 'Evidence is blank')
      return { path, hash: digest(data) }
    })
  }
  function session(run) {
    const dir = directory(run, root)
    if (!missions.has(dir)) {
      const board = inspect(root, dir)
      const state = loadState(bytes(dir, 'mission.json'))
      need(board.sequence === state.events.length, 'Mission changed during review')
      const tasks = new Map(board.tasks.map(t => [t.id, t]))
      const records = new Map(state.records.map(r => [r.id, r]))
      const blocks = new Map()
      state.events.forEach((e, i) => { if (e.action === 'block') blocks.set(e.id, i) })
      const expiry = new Map()
      for (const t of board.tasks) expiry.set(t.id, earliest(t.expires, ...t.after.map(p => expiry.get(p))))
      missions.set(dir, { board, state, tasks, records, blocks, expiry })
    }
    return missions.get(dir)
  }
  function mission(run, task, kind, event) {
    need(id(task), 'Choose a mission task')
    const { board, state, tasks, records, blocks, expiry } = session(run)
    const dir = board.run
    const row = tasks.get(task)
    const success = row?.state === 'done'
    need(row && (kind !== 'success' || success), 'Mission success requires current completion evidence')
    if (kind === 'blocker' || kind === 'failure') {
      // A resolved interruption remains a historical observation, never a current instruction.
      const index = event ?? blocks.get(task)
      const incident = state.events[index]
      need(incident?.id === task && incident.action === 'block', 'No recorded interruption for this task')
      return { run: dir, task, event: index, signature: digest(incident) }
    }
    need(success && board.status !== 'review', 'Mission task does not have current proof')
    const result = records.get(task)
    const historical = result.scope ? result.scope !== row.scope : result.revision !== board.revision
    return { run: dir, task, event: result.event, signature: digest(result),
      evidence: result.proof.map(p => p.hash), revision: result.revision, historical, expires: expiry.get(task) }
  }
  function note(key) {
    need(id(key), 'Choose a memory note ID')
    if (!notes) {
      const current = memory('recall', root, store, context)
      const snapshot = parse(store, 'snapshots/' + current.version + '.json')
      const fresh = new Set(current.fresh.map(n => n.id))
      notes = new Map(snapshot.notes.filter(n => fresh.has(n.note.id)).map(n => [n.note.id, n]))
    }
    const entry = notes.get(key)
    need(entry, 'Memory note is missing or stale')
    const paths = new Set(), deadlines = []
    const pending = new Set([key])
    for (const dep of pending) {
      const data = notes.get(dep).note
      for (const path of data.sources) paths.add(path)
      for (const parent of data.after ?? []) pending.add(parent)
      if (data.expires) deadlines.push(data.expires)
    }
    return { id: key, signature: entry.signature, sources: [...paths],
      expires: earliest(...deadlines), evidence: entry.evidence }
  }
  return { sources, proof, mission, note, session }
}

// Generate local starting points from event metadata. Keep raw observations and blocker text in RUN.
function suggest(list, check, context, run) {
  const { board, state, blocks } = check.session(run)
  need(board.status !== 'review', 'Reconcile mission drift before suggesting lessons')
  const seen = new Set(list.filter(e => e.context === context).map(e => e.mission?.signature))
  const present = new Set(state.snapshot.files.filter(f => f.hash).map(f => f.path))
  const drafts = [], skipped = [], needsReplay = []
  for (const row of board.tasks) {
    const kinds = []
    if (blocks.has(row.id)) kinds.push('blocker')
    if (row.state === 'done') kinds.push('success')
    if (!kinds.length) continue
      const paths = [...new Set([...(row.reads ?? present), ...row.writes])].filter(p => present.has(p))
    if (!paths.length || !id(row.id)) {
      skipped.push(row.id)
      continue
    }
    for (const kind of kinds) {
      const { signature, historical } = check.mission(run, row.id, kind)
      if (seen.has(signature)) continue
      if (historical) {
        needsReplay.push(row.id)
        continue
      }
      const layers = [...new Set(row.gate?.checks.map(c => c.layer) ?? [])]
      const stage = row.kind
      const isBlock = kind === 'blocker'
      const summary = isBlock ? 'Execution paused at ' + row.id + ' during ' + stage + '.'
        : row.id + ' completed ' + (blocks.has(row.id) ? 'after an interruption' : 'with recorded evidence') + '.'
      const practice = isBlock ? 'Recheck the recorded blocker before starting this branch.'
        : layers.length ? 'Repeat checks at the observed layers · ' + layers.join(', ')
        : 'Repeat the recorded acceptance check on the new revision.'
      drafts.push({ id: 'case-' + signature.slice(0,16), kind, topic: row.id, task: row.id, capture: signature,
        summary, practice, sources: paths })
    }
  }
  return { decision: 'draft', entries: drafts, skipped, needsReplay,
    note: 'Inspect original results, refine the topic and practice, then propose selected entries for review.' }
}

const description = ['id', 'kind', 'topic', 'summary', 'practice', 'expires']
function add(input, check, context, run) {
  fields(input, [...description, 'sources', 'evidence', 'task', 'note', 'supersedes', 'capture'])
  validate(input)
  const { id: key, kind, topic, summary, practice, supersedes } = input
  const item = { id: key, kind, topic, summary, practice, context, created: now() }
  if (supersedes !== undefined) {
    need(id(supersedes) && supersedes !== key, 'Choose a prior entry to supersede')
    item.supersedes = supersedes
  }
  if (input.task !== undefined) item.mission = check.mission(run, input.task, kind)
  if (input.capture !== undefined) need(item.mission?.signature === input.capture,
    'The proposed event changed. Regenerate the suggestions.')
  if (input.note !== undefined) item.note = check.note(input.note)
  if (input.evidence !== undefined) item.proof = check.proof(input.evidence)
  if (item.mission?.historical) need(item.proof?.some(p => !item.mission.evidence.includes(p.hash)),
    'Attach a fresh local replay for a historical mission result')
  need(item.note || item.proof || item.mission, 'Attach local, mission or project memory evidence')
  need(kind !== 'failure' || item.proof, 'Record actual failure evidence separately from an interruption')
  if (input.sources !== undefined) array(input.sources)
  const paths = [...new Set([...(input.sources ?? []), ...(item.note?.sources ?? [])])]
  item.sources = check.sources(paths)
  const expires = earliest(input.expires, item.note?.expires, item.mission?.expires)
  if (expires) item.expires = expires
  return item
}

function stale(item, check, context) {
  const reasons = []
  if (item.context !== context) reasons.push('Context changed')
  if (item.expires && Date.parse(item.expires) <= Date.now()) reasons.push('Expired')
  function verify(reason, expected, test) {
    try { if (digest(expected) === digest(test())) return } catch {}
    reasons.push(reason)
  }
  verify('Source changed or missing', item.sources, () => check.sources(item.sources.map(f => f.path)))
  if (item.proof) verify('Evidence changed or missing', item.proof, () => check.proof(item.proof.map(p => p.path)))
  if (item.note) verify('Memory changed or stale', item.note, () => check.note(item.note.id))
  const m = item.mission
  if (m) verify('Mission proof changed or stale', m, () => check.mission(m.run, m.task, item.kind, m.event))
  return reasons
}
const normalize = value => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()
function accepted(list) {
  const keep = list.filter(item => item.review?.decision === 'accept')
  const replaced = new Set(keep.map(item => item.supersedes))
  return keep.filter(item => !replaced.has(item.id))
}
function checkReplacement(item, list) {
  const current = accepted(list).filter(e => e.context === item.context && normalize(e.topic) === normalize(item.topic))
  if (item.supersedes) need(current.some(e => e.id === item.supersedes && e.kind === item.kind),
    'Supersede a current reviewed entry of the same kind and topic')
  if (item.kind === 'decision') need(!current.some(e => e.kind === 'decision' && e.id !== item.supersedes),
    'A decision exists for this topic. Supersede it explicitly.')
}
const basis = (identity, item) => digest([identity, item])
function review(identity, list, check, context, args) {
  const [key, pin, decision, reason, owner] = args
  const item = list.find(e => e.id === key)
  need(item && !item.review && item.context === context && pin === basis(identity, item),
    'Review the current proposal and its exact basis')
  need(['accept', 'reject'].includes(decision) && clean(reason), 'Record a review and a concise sanitized reason')
  if (decision === 'accept') {
    need(!stale(item, check, context).length, 'Recheck stale evidence before accepting')
    checkReplacement(item, list)
    if (item.kind === 'decision') need(clean(owner), 'Record the business owner decision reference')
  }
  need(args.length === (decision === 'accept' && item.kind === 'decision' ? 5 : 4), usage)
  item.review = { decision, reason, at: now(), ...(owner ? { owner } : {}) }
}

function report(identity, list, check, context, query = '') {
  const terms = normalize(query).split(/\s+/u).filter(Boolean)
  const current = new Set(accepted(list))
  const rows = [], archived = [], old = [], proposed = []
  for (const entry of list) {
    const { id, topic, kind, summary, practice, supersedes, created, review } = entry
    const sources = entry.sources.map(f => f.path)
    const text = normalize([id, topic, summary, practice, ...sources].join(' '))
    const matches = terms.filter(term => text.includes(term)).length
    if (terms.length && !matches) continue
    if (review && !current.has(entry)) {
      archived.push({ id, state: review.decision === 'reject' ? 'rejected' : 'superseded' })
      continue
    }
    const reasons = stale(entry, check, context)
    const ref = { id, topic, kind, summary, practice, sources, created, supersedes,
      evidence: entry.proof?.map(f => f.path), note: entry.note?.id, task: entry.mission?.task,
      revision: entry.mission?.revision, historical: entry.mission?.historical,
      expires: entry.expires, transfer: entry.transfer }
    if (reasons.length) old.push({ id, reasons, ...(!review && { basis: basis(identity, entry) }) })
    else if (!review) proposed.push({ ...ref, basis: basis(identity, entry) })
    else rows.push({ ...ref, review, matches })
  }
  rows.sort((a,b) => b.matches - a.matches || b.created.localeCompare(a.created))
  // Count repeated failure evidence once, even if files were renamed or notes duplicated.
  const groups = new Map(), byId = new Map(list.map(e => [e.id, e]))
  for (const row of rows) {
    if (row.kind !== 'failure') continue
    const key = normalize(row.topic)
    if (!groups.has(key)) groups.set(key, { topic: row.topic, failures: [], seen: new Set() })
    const group = groups.get(key)
    const hashes = byId.get(row.id).proof.map(f => f.hash)
    if (hashes.every(hash => !group.seen.has(hash))) group.failures.push(row.id)
    hashes.forEach(hash => group.seen.add(hash))
  }
  const recurring = [...groups.values()].filter(g => g.failures.length >= 2).map(({ topic, failures }) =>
    ({ topic, failures, suggestion: 'Compare the failures and propose a repeatable regression check for review.' }))
  return { decision: old.length ? 'pending' : proposed.length ? 'review' : 'current',
    fresh: rows, proposed, recurring, stale: old, archived,
    note: 'Advisory history only. Recheck the original behavior, policy and scope before use.' }
}

function bundleFile(file) {
  need(typeof file === 'string' && /^[a-z0-9_-]+\.json$/i.test(file) &&
    !/^(?:journal(?:-.+)?|notes|tasks|mission|board)\.json$/i.test(file), 'Use a new simple bundle filename inside STORE')
  return file
}
function transferOut(store, context, list, check, file) {
  const active = accepted(list)
  const selected = entries(parse(store, 'journal-share.json')).map(publication => {
    fields(publication, ['id','summary','practice'])
    const record = active.find(e => e.id === publication.id)
    need(record && !stale(record, check, context).length, 'Export only current reviewed entries')
    const { id, kind, topic, expires } = record
    const item = { id, kind, topic, ...publication, ...(expires ? { expires } : {}), sourceHash: digest(record.sources) }
    validate(item)
    return item
  })
  const bundle = { format: 'proofclimb-lessons-1', context: digest(context), entries: selected }
  const checksum = digest(bundle)
  writeFileSync(join(store, bundleFile(file)), JSON.stringify({ ...bundle, checksum }, null, 2) + '\n',
    { flag: 'wx', mode: 0o600 })
  return { decision: 'exported', ids: selected.map(e => e.id), checksum }
}

function transferIn(action, identity, store, context, list, check, file, pin) {
  const { checksum, ...bundle } = parse(store, bundleFile(file))
  fields(bundle, ['format','context','entries'])
  need(bundle.format === 'proofclimb-lessons-1' && checksum === digest(bundle) && bundle.context === digest(context),
    'Bundle integrity or environment mismatch')
  const rows = entries({ entries: bundle.entries })
  for (const row of rows) {
    fields(row, [...description, 'sourceHash'])
    validate(row)
    need(sha(row.sourceHash) && !list.some(e => e.id === row.id), 'Invalid or duplicate transferred ID')
  }
  if (action === 'inspect' && !stat(join(store,'journal-bindings.json')))
    return { decision: 'unbound', entries: rows, next: 'Check these summaries and attach local source paths and new proof.' }
  const bindings = entries(parse(store, 'journal-bindings.json'))
  need(bindings.length === rows.length, 'Bind every transferred entry exactly once')
  const incoming = rows.map(({ sourceHash, ...description }) => {
    const binding = bindings.find(e => e.id === description.id)
    fields(binding, ['id','sources','evidence','supersedes'])
    const item = add({ ...description, ...binding }, check, context)
    need(sourceHash === digest(item.sources), 'Source mismatch. Repeat discovery on the new checkout.')
    item.transfer = checksum
    return item
  })
  const key = digest([identity, checksum, incoming.map(({ created, ...item }) => item)])
  if (action === 'inspect') return { decision: 'review', entries: rows, basis: key }
  need(pin === key, 'Inspect this transfer with the current local evidence before import')
  list.push(...incoming)
}

export function journal(action, root, store, context, ...args) {
  const count = { suggest: [1], add: [0,1], recall: [0,1], review: [4,5], export: [1], inspect: [1], import: [2] }
  need(Object.hasOwn(count, action) && count[action].includes(args.length) && clean(context), usage)
  root = directory(root)
  store = directory(store, root)
  const identity = digest(root)
  const check = inputs(root, store, context)
  const writer = ['add', 'review', 'import'].includes(action)
  const lock = join(store, 'journal.lock')
  if (writer) writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 })
  try {
    const list = open(store, identity, ['suggest','add','inspect','import'].includes(action))
    if (action === 'suggest') return suggest(list, check, context, args[0])
    if (action === 'export') return transferOut(store, context, list, check, args[0])
    if (action === 'inspect' || action === 'import') {
      const preview = transferIn(action, identity, store, context, list, check, ...args)
      if (preview) return preview
    }
    if (action === 'add') {
      for (const input of entries(parse(store,'journal-inbox.json'))) {
        need(!list.some(e => e.id === input.id), 'Use a new proposal ID')
        const item = add(input, check, context, args[0])
        checkReplacement(item, list)
        list.push(item)
      }
    }
    if (action === 'review') review(identity, list, check, context, args)
    const result = report(identity, list, check, context, action === 'recall' ? args[0] : '')
    if (writer) save(store, identity, list)
    return result
  } finally { if (writer) unlinkSync(lock) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [action, ...args] = process.argv.slice(2)
    if (!action || ['help','--help'].includes(action)) console.log(usage)
    else {
      const result = journal(action, ...args)
      console.log(JSON.stringify(result, null, 2))
      if (action === 'recall' && result.decision === 'pending') process.exitCode = 2
    }
  } catch (error) {
    console.log(JSON.stringify({ decision: 'pending', reason: error.message }))
    process.exitCode = 2
  }
}
