// Ordered, synthetic events only. Both orders in a log are a reason to test,
// not evidence of concurrency. The type is part of the object's identity.
import { need } from './progress.mjs'

const key = parts=>JSON.stringify(parts)
const label = s=>typeof s==='string' && s.length<=128 && s.trim().length>0
const record = (x,fields)=>x && Object.getPrototypeOf(x)===Object.prototype &&
  Reflect.ownKeys(x).length===fields.length && fields.every(k=>Object.hasOwn(x,k))

function bump(index,id,row) {
  if (!index.has(id)) index.set(id,{...row,count:0})
  const item = index.get(id)
  item.count++
  return item
}
const ranked = index=>[...index.values()].sort((a,b)=>b.count-a.count)

export function mineProcess(events) {
  need(Array.isArray(events) && events.length>0 && events.length<=16384,
    'Use 1 to 16384 events in confirmed execution order')
  const ids = new Set(), traces = new Map(), joins = new Map()
  let links = 0
  for (const event of events) {
    need(record(event,['id','action','objects']) && label(event.id) && label(event.action) &&
      !ids.has(event.id),'Use distinct event IDs and named actions')
    ids.add(event.id)
    need(Array.isArray(event.objects) && event.objects.length>0 && event.objects.length<=16,
      'Link each event to 1 to 16 objects')
    links+=event.objects.length
    need(links<=65536,'Use at most 65536 event links')
    const types = []
    for (const object of event.objects) {
      need(record(object,['type','id']) && label(object.type) && label(object.id),
        'Identify each object by type and ID')
      const id = key([object.type,object.id])
      if (!traces.has(id)) traces.set(id,{type:object.type,id:object.id,path:[]})
      const path = traces.get(id).path
      need(path.at(-1)!==event,'Use distinct objects within each event')
      path.push(event)
      types.push(object.type)
    }
    // Include singletons. Losing one link can turn a shared write into a solo write.
    types.sort()
    bump(joins,key([event.action,types]),{action:event.action,types,sample:event.id})
  }

  const edges = new Map(), starts = new Map(), ends = new Map(), variants = new Map()
  const pairs = new Set()
  for (const {type,id,path} of traces.values()) {
    const steps = path.map(e=>e.action)
    bump(variants,key([type,steps]),{type,steps,sample:id})
    for (const [index,{action,id:event}] of [[starts,path[0]],[ends,path.at(-1)]]) {
      bump(index,key([type,action]),{type,action,sample:event})
    }
    const seen = new Set()
    for (let i=1;i<path.length;i++) {
      const from = path[i-1].action, to = path[i].action
      const sample = [path[i-1].id,path[i].id]
      const edge = bump(edges,key([type,from,to]),{type,from,to,support:0,pairs:0,sample})
      if (!seen.has(edge)) edge.support++
      seen.add(edge)
      // Each event ID has one action, even when two objects share this step.
      const pair = key([type,...sample])
      if (!pairs.has(pair)) edge.pairs++
      pairs.add(pair)
    }
  }

  const ordered = ranked(edges), conflicts = []
  for (const {type,from,to,sample} of ordered) {
    if (from>=to) continue
    const other = edges.get(key([type,to,from]))
    if (other) conflicts.push({type,from,to,forward:[...sample],reverse:[...other.sample]})
  }
  return {events:events.length,objects:traces.size,links,edges:ordered,starts:ranked(starts),
    ends:ranked(ends),variants:ranked(variants),joins:ranked(joins),conflicts}
}

// Compare shape, not ID equality or volume. Event and object IDs in samples
// identify evidence within the observed log. Missing coverage is counted apart.
export function replayProcess(referenceEvents,observedEvents,options={}) {
  need(record(options,[]) || record(options,['limit']),'Use only the process replay limit')
  const {limit=32} = options
  need(Number.isSafeInteger(limit) && limit>=1 && limit<=256,'Use a replay limit of 1 to 256')
  const expected = mineProcess(referenceEvents), actual = mineProcess(observedEvents)
  const deviations = [], missing = {}
  let total = 0
  for (const [group,fields] of [
    ['starts',['type','action']],['ends',['type','action']],['edges',['type','from','to']],
    ['joins',['action','types']],['variants',['type','steps']]
  ]) {
    const identity = row=>key(fields.map(field=>row[field]))
    const known = new Set(expected[group].map(identity))
    for (const row of actual[group]) {
      if (known.delete(identity(row))) continue
      total++
      if (deviations.length<limit) deviations.push({group,...row})
    }
    missing[group] = known.size
  }
  return {decision:total || Object.values(missing).some(Boolean) ? 'review' : 'observed',
    total,omitted:total-deviations.length,deviations,missing}
}
