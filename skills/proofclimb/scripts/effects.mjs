// Compare two independent captures from disposable fixtures. No DB or service access.
import { lstatSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { canonical } from './reconciliation.mjs'
import { digest, need } from './atlas-scan.mjs'

const pin=x=>digest(JSON.stringify(canonical(x)))
const label=v=>typeof v==='string' && !!v.trim() && v.length<=160
const name=v=>label(v) && /^[A-Za-z_][\w.-]*$/.test(v)
const key=v=>label(v) || Number.isSafeInteger(v)
const encode=(table,id)=>JSON.stringify([table,id])
const plain=x=>x && typeof x==='object' && !Array.isArray(x)
const scalar=x=>x===null || ['number','string','boolean'].includes(typeof x)
const compare=(a,b)=>a<b?-1:a>b?1:0

function build(data,relations,start) {
  need(plain(data) && Object.keys(data).length<=128,'Missing or oversized snapshot')
  const rows=new Map(),graph=new Map()
  let incomplete=0,edges=0
  for(const [table,records] of Object.entries(data)){
    need(name(table) && Array.isArray(records),'Invalid table')
    for(const row of records){
      need(plain(row) && key(row.id) && Object.keys(row).every(k=>name(k) && scalar(row[k])),'Use scalar columns with exact primary keys')
      const id=encode(table,row.id)
      need(!rows.has(id) && rows.size<20000,'Duplicate key or too many rows')
      rows.set(id,row)
      graph.set(id,[])
    }
  }
  for(const {from,field,to} of relations){
    need(Object.hasOwn(data,from) && Object.hasOwn(data,to),'Missing relation table')
    for(const row of data[from]){
      need(++edges<=200000,'Split large graphs')
      if(row[field]===null)continue
      if(!Object.hasOwn(row,field)){incomplete++;continue}
      need(key(row[field]),'Invalid foreign key')
      const a=encode(from,row.id),b=encode(to,row[field])
      if(!rows.has(b)){incomplete++;continue}
      graph.get(a).push({key:b,via:field,direction:'parent'})
      graph.get(b).push({key:a,via:field,direction:'child'})
    }
  }
  // Traverse the two graphs separately. A link from a previous state cannot
  // complete a path that starts in the new state.
  const paths=new Map(),queue=[]
  if(rows.has(start)){paths.set(start,[]);queue.push(start)}
  for(const current of queue){
    const steps=paths.get(current)
    for(const {key,via,direction} of graph.get(current)){
      const existing=paths.get(key)
      if(existing && existing.length<=steps.length)continue
      if(steps.length>=24){incomplete++;continue}
      const table=JSON.parse(key)[0]
      const path=[...steps,{table,via,direction}]
      if(existing){
        if(sharedParent(existing) && !sharedParent(path))paths.set(key,path)
        continue
      }
      paths.set(key,path)
      queue.push(key)
    }
  }
  return {rows,paths,incomplete}
}

function sharedParent(path){
  return path.some((e,i)=>e.direction==='child' && path.slice(0,i).some(p=>p.direction==='parent'))
}
// Follow a removed root only when the same surviving primary keys in
// different dependent tables agree on a single pre-existing successor.
// A common owner, one table or an unrelated new row cannot establish this.
function redirect(root,before,a,b,relations){
  const candidates=new Map()
  for(const {from,field,to} of relations){
    if(to!==root.table)continue
    for(const row of before[from]){
      if(row[field]!==root.id)continue
      const next=b.rows.get(encode(from,row.id))?.[field]
      if(next==null || next===root.id)continue
      const target=encode(to,next)
      if(!candidates.has(target))candidates.set(target,new Map())
      candidates.get(target).set(from,field)
    }
  }
  if(!candidates.size)return {}
  const [target,sources]=candidates.entries().next().value
  if(candidates.size!==1 || sources.size<2 || !a.rows.has(target) || !b.rows.has(target))
    return {reason:'uncertain-successor'}
  return {target,evidence:{key:digest(target),table:root.table,
    via:[...sources].map(([table,field])=>({table,field}))}}
}

function observe(row,relations){
  const {id,kind,root,before,after,events,checks,rollback,rejection=null}=row
  need(rejection===null || name(rejection),'Use a stable observed rejection code')
  need(label(id) && ['update','delete','restore','transfer'].includes(kind) &&
    name(root?.table) && key(root.id) && typeof rollback==='boolean','Check observation identity and rollback')
  need(Array.isArray(events) && events.length<=5000 && events.every(e=>
    name(e.service) && name(e.action) && label(e.correlation)),'Check observed event fields')
  const seen=new Set()
  need(Array.isArray(checks) && checks.length<=5000 && checks.every(c=>label(c.name) &&
    typeof c.pass==='boolean' && !seen.has(c.name) && seen.add(c.name)),'Check named controls')
  const start=encode(root.table,root.id)
  const a=build(before,relations,start), b=build(after,relations,start)
  need(pin(Object.keys(before))===pin(Object.keys(after)),'Table projection changed')
  need(a.rows.has(start) || b.rows.has(start),'Root not captured')
  const changes=[],reasons=[]
  const follow=kind==='delete' && !b.rows.has(start)?redirect(root,before,a,b,relations):{}
  if(follow.reason)reasons.push(follow.reason)
  const successor=follow.target && build(after,relations,follow.target)
  if(a.incomplete+b.incomplete || successor?.incomplete)reasons.push('incomplete-graph')
  if(!checks.length || checks.some(c=>!c.pass))reasons.push('control')
  if(!rollback)reasons.push('rollback')
  if(events.some(e=>e.correlation!==id))reasons.push('uncorrelated-event')
  let unrelated=0,shared=0
  for(const key of [...new Set([...a.rows.keys(),...b.rows.keys()])].sort()){
    const x=a.rows.get(key), y=b.rows.get(key)
    const fields=[...new Set([...Object.keys(x || {}),...Object.keys(y || {})])].filter(f=>x?.[f]!==y?.[f]).sort()
    if(!fields.length)continue
    if(x && y && fields.some(f=>!Object.hasOwn(x,f) || !Object.hasOwn(y,f)))reasons.push('column-projection')
    const old=a.paths.get(key) || null, now=b.paths.get(key) || null
    const paths=[old,now].filter(Boolean)
    const indirect=paths.length && paths.every(sharedParent)
    const onward=successor?.paths.get(key)
    const attached=onward && onward.every(step=>step.direction==='child')
    const link=key===start?'root':attached?'successor':!paths.length?'unlinked':indirect?'shared-parent':'reachable'
    if(link==='unlinked')unrelated++
    if(link==='shared-parent')shared++
    need(changes.length<2000,'Split large change sets')
    changes.push({table:JSON.parse(key)[0],key:digest(key),link,fields,
      change:!x?'insert':!y?'remove':'update',before:old,after:now,...(attached?{viaSuccessor:onward}:{})})
  }
  if(!changes.length && !rejection)reasons.push('no-observed-change')
  if(rejection && changes.length)reasons.push('change-on-rejection')
  if(unrelated)reasons.push('unlinked-change')
  if(shared)reasons.push('shared-parent')
  const matched=events.filter(e=>e.correlation===id)
  const signals=matched.map(({service,action})=>({service,action}))
  const snapshot=state=>[...state.rows].sort(([a],[b])=>compare(a,b))
  const fingerprint=pin({id,kind,root,rejection,relations,before:snapshot(a),after:snapshot(b),events,
    checks:[...checks].sort((a,b)=>compare(a.name,b.name)),rollback})
  return {id,kind,rejection,successor:follow.evidence,checks:checks.length,rollback,unrelated,shared,signals,
    unmatched:events.length-matched.length,eventCoverage:matched.length?'observed':'unknown',
    missingLinks:a.incomplete+b.incomplete+(successor?.incomplete || 0),changes,reasons:[...new Set(reasons)],fingerprint}
}

export function effects(first,repeat,links) {
  const [a,b,relations]=canonical([first,repeat,links])
  need(Buffer.byteLength(JSON.stringify([a,b,relations]))<=16777216,'Split large captures')
  const fk=new Set()
  need(Array.isArray(relations) && relations.length<=1024 && relations.every(r=>
    name(r.from) && name(r.to) && name(r.field) && !fk.has(encode(r.from,r.field)) &&
    fk.add(encode(r.from,r.field))),'Invalid or ambiguous relations')
  need(Array.isArray(a) && Array.isArray(b) && a.length>0 && a.length<=256 && a.length===b.length &&
    [a,b].every(rows=>new Set(rows.map(r=>r.id)).size===rows.length),'Supply matching unique cases')
  relations.sort((x,y)=>compare(encode(x.from,x.field),encode(y.from,y.field)))
  const second=new Map(b.map(row=>[row.id,row]))
  let bytes=0
  const cases=a.map(row=>{
    need(second.has(row.id),'Missing repeat')
    const x=observe(row,relations), y=observe(second.get(row.id),relations)
    const reasons=new Set([...x.reasons,...y.reasons])
    if(x.fingerprint!==y.fingerprint)reasons.add('repeat-drift')
    const result={...x,repeat:y.fingerprint,reasons:[...reasons],status:reasons.size?'review':'reproduced'}
    bytes+=Buffer.byteLength(JSON.stringify(result))
    need(bytes<=16777216,'Split the report into smaller captures')
    return result
  })
  return {decision:cases.some(c=>c.reasons.length)?'review':'reproduced',cases,
    limits:['One shortest path per state. Connectivity and correlation do not establish causality.',
      'Verify process independence, event coverage and policy separately. A replay describes only projected fields.']}
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  try {
    const files=process.argv.slice(2)
    need(files.length===3 && new Set(files).size===3,'Supply separate captures')
    const seen=new Set()
    const result=effects(...files.map(file=>{
      const stat=lstatSync(file,{bigint:true})
      const identity=String(stat.dev)+'/'+stat.ino
      need(stat.isFile() && stat.size<=8388608n && !seen.has(identity),'Check input files')
      seen.add(identity)
      return JSON.parse(readFileSync(file,'utf8'))
    }))
    console.log(JSON.stringify(result))
    if(result.decision==='review')process.exitCode=2
  }catch{
    console.log(JSON.stringify({decision:'review',error:'Check effects FIRST.json REPEAT.json RELATIONS.json and capture limits.'}))
    process.exitCode=2
  }
}
