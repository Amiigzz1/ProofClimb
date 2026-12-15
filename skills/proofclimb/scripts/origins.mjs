// A declared field revision is immutable. A guard can affect a result without
// contributing its value. Never substitute a current owner for a historical one.
import { digest, need } from './progress.mjs'
import { shape } from './witness.mjs'

const named = s=>typeof s==='string' && s.length<=128 && s.trim().length>0

export function traceOrigins(records,output) {
  need(Array.isArray(records) && records.length && records.length<=8192,'Use 1 to 8192 field revisions')
  const versions = new Map(), consumers = new Map()
  let links = 0
  for (const row of records) {
    shape(row,['id','actor','activity','direct','indirect'],'revision')
    const {id,actor,activity,direct,indirect} = row
    need(named(id) && named(actor) && named(activity) && !versions.has(id),'Use unique revisions and named actors and activities')
    need(Array.isArray(direct) && Array.isArray(indirect) && direct.length+indirect.length<=128,
      'Use at most 128 dependencies on each revision')
    for (const refs of [direct,indirect]) {
      need(new Set(refs).size===refs.length,'Do not repeat a dependency within a role')
      for (const input of refs) {
        need(versions.has(input),'Use a prior revision for every dependency')
        need(++links<=65536,'Use at most 65536 dependencies')
        if (!consumers.has(input)) consumers.set(input,new Set())
        consumers.get(input).add(id)
      }
    }
    versions.set(id,{id,actor,activity,direct:[...direct],indirect:[...indirect]})
  }
  need(versions.has(output),'Choose a recorded revision')
  // Visit a revision at most twice. A shared ancestor may be both data and control.
  const seen = {direct:new Set(),indirect:new Set()}
  const queue = [[output,'direct']]
  seen.direct.add(output)
  const roots = {direct:[],indirect:[]}
  for (const [id,role] of queue) {
    const row = versions.get(id)
    if (!row.direct.length) roots[role].push(id)
    for (const kind of ['direct','indirect']) {
      const next = role==='indirect' ? role : kind
      for (const parent of row[kind]) if (!seen[next].has(parent)) {
        seen[next].add(parent)
        queue.push([parent,next])
      }
    }
  }
  const downstream = new Set([output])
  for (const id of downstream) for (const child of consumers.get(id) ?? []) downstream.add(child)
  downstream.delete(output)
  const ancestry = [...versions.values()].filter(r=>seen.direct.has(r.id) || seen.indirect.has(r.id))
  return {output,roots,ancestry,downstream:[...downstream],pin:digest([output,[...versions.values()]])}
}
