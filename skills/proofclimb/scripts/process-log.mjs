// Local event mining. No inference of a contract or repair from frequencies.
import { need, digest } from './progress.mjs'
const id = v => typeof v === 'string' && v.trim() && v.length <= 128
const count = (table,key) => table.set(key,(table.get(key) ?? 0)+1)
const pair = (a,b) => JSON.stringify([a,b])

export function mineLog(events,options={}) {
  need(Object.getPrototypeOf(options)===Object.prototype && Reflect.ownKeys(options).every(k=>k==='window'),'Unknown mining option')
  const {window=1}=options
  need(Array.isArray(events) && events.length>0 && events.length<=32768 &&
    Number.isSafeInteger(window) && window>=1 && window<=8,'Use 1–32768 events and a window of 1–8')
  const streams=new Map()
  for(const e of events) {
    need(e && id(e.caseId) && id(e.action) && Number.isSafeInteger(e.sequence) &&
      (e.time===undefined || Number.isSafeInteger(e.time)),'Supply case, activity and integer sequence')
    const rows=streams.get(e.caseId) ?? []
    rows.push({action:e.action,sequence:e.sequence,time:e.time})
    streams.set(e.caseId,rows)
  }
  const starts=new Map(), ends=new Map(), transitions=new Map(), variants=new Map()
  for(const rows of streams.values()) {
    rows.sort((a,b)=>a.sequence-b.sequence)
    count(starts,rows[0].action)
    count(ends,rows.at(-1).action)
    count(variants,JSON.stringify(rows.map(e=>e.action)))
    const seen=new Set()
    let time
    for(let i=0;i<rows.length;i++) {
      const row=rows[i]
      if(i) need(row.sequence!==rows[i-1].sequence,'Resolve ambiguous case order')
      if(row.time!==undefined) {
        need(time===undefined || time<=row.time,'Resolve decreasing event times')
        time=row.time
      }
      if(i<window) continue
      const old=rows[i-window], k=pair(old.action,row.action)
      const edge=transitions.get(k) ?? {from:old.action,to:row.action,count:0,cases:0,timed:0,total:0}
      edge.count++
      if(!seen.has(k)) edge.cases++
      seen.add(k)
      if(old.time!==undefined && row.time!==undefined) {
        edge.timed++
        edge.total+=row.time-old.time
        need(Number.isSafeInteger(edge.total),'Duration overflow')
      }
      transitions.set(k,edge)
    }
  }
  const ordered=m=>[...m].sort(([a],[b])=>a<b?-1:a>b?1:0)
  const edges=ordered(transitions).map(([,v])=>v)
  const report={window,cases:streams.size,events:events.length,starts:ordered(starts),ends:ordered(ends),edges,
    variants:ordered(variants).map(([k,count])=>({actions:JSON.parse(k),count}))}
  return {...report,pin:digest(report)}
}
