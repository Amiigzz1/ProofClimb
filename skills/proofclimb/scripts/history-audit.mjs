// Audit a complete, bounded stream independently of saved checkpoints.
// No network access. Reducers and projection functions must be trusted.
import { isDeepStrictEqual as equal } from 'node:util'
import { canonical } from './reconciliation.mjs'
import { digest, need } from './progress.mjs'

const word=v=>typeof v==='string' && v.trim() && v.length<=128
const version=v=>Number.isSafeInteger(v)&&v>=0
function history(rows) {
  need(Array.isArray(rows) && rows.length && rows.length<=8192,'Supply at most 8192 complete events')
  const list=canonical(rows)
  need(Buffer.byteLength(JSON.stringify(list))<=8388608,'Split large streams')
  return list
}

export function auditHistory(events,{initial,apply,project=s=>s},snapshots=[]) {
  const log=history(events)
  need([initial,apply,project].every(f=>typeof f==='function') && Array.isArray(snapshots) &&
    snapshots.length<=128,'Supply a reducer and up to 128 checkpoints')
  const stream=log[0].stream
  const ids=new Set(), cuts=new Set()
  for(const [i,e] of log.entries()) {
    need(word(stream) && stream===e.stream && word(e.id) && !ids.has(e.id) && e.version===i+1,
      'Resolve mixed streams, missing revisions or duplicate events')
    ids.add(e.id)
  }
  const checkpoints=canonical(snapshots)
  let work=log.length, size=0
  for(const s of checkpoints) {
    need(s.stream===stream && version(s.version) && s.version<=log.length &&
      !cuts.has(s.version) && Object.hasOwn(s,'state'),'Check checkpoint scope and version')
    cuts.add(s.version)
    work+=log.length-s.version
  }
  need(work<=65536,'Split checkpoint suffix comparisons')
  const pin=value=>{
    const raw=JSON.stringify(canonical(value))
    size+=Buffer.byteLength(raw)
    need(size<=33554432,'Split large replay output')
    return digest(raw)
  }
  function replay() {
    const baseline=[],failures=[],proof=[]
    const at=(state,i)=>pin(project(structuredClone(state),i))
    function walk(start,state,control) {
      let first=null
      for(let n=start;n<=log.length;n++) {
        if(n>start)state=canonical(apply(state,structuredClone(log[n-1])))
        const h=at(state,n)
        if(control)baseline.push(h)
        else if(h!==baseline[n] && first===null)first=n
        proof.push(h)
      }
      if(first!==null)failures.push({cut:start,first})
    }
    walk(0,canonical(initial()),true)
    for(const s of checkpoints)walk(s.version,structuredClone(s.state),false)
    return {stream,version:log.length,cuts:checkpoints.length,failures,final:baseline.at(-1),
      pin:digest([log,checkpoints,proof])}
  }
  const a=replay()
  need(equal(a,replay()),'Non-repeatable history')
  return {...a,decision:a.failures.length?'different':a.cuts?'matched':'review'}
}

// Each opener is a separate obligation. Events arrive in strictly increasing
// sequence order. A watermark is an explicit completeness assertion.
export function linkEvents(input,options) {
  const {open,close,cancel,within,watermark,consume='first'}=options
  const names=[open,close,...(cancel===undefined?[]:[cancel])]
  need(Object.keys(options).every(k=>['open','close','cancel','within','watermark','consume'].includes(k)) &&
    names.every(word) && new Set(names).size===names.length && version(within) &&
    (watermark===undefined || version(watermark)) && ['first','last','all'].includes(consume),
    'Use distinct activity names, a deadline and an explicit matching policy')
  const events=history(input)
  const active=new Map(), matches=[], cancelled=[], unmatched=[], expired=[], pending=[]
  let time=-1, previous=-1, starts=0
  for(const e of events) {
    need(word(e.key) && word(e.action) && version(e.time) && e.time>=time &&
      version(e.sequence) && e.sequence>previous,'Order the stream explicitly before matching')
    previous=e.sequence
    time=e.time
    const queue=active.get(e.key)??[]
    // The upper bound is inclusive. Events with another key cannot close this one.
    while(queue.length && queue[0].due<time)expired.push(queue.shift().sequence)
    if(e.action===open) {
      need(version(e.time+within),'Deadline overflow')
      queue.push({sequence:e.sequence,due:e.time+within})
      starts++
    } else if(e.action===close || e.action===cancel) {
      if(!queue.length)unmatched.push(e.sequence)
      else {
        const used=consume==='all'?queue.splice(0):[consume==='first'?queue.shift():queue.pop()]
        for(const v of used)(e.action===cancel?cancelled:matches).push([v.sequence,e.sequence])
      }
    }
    active.set(e.key,queue)
  }
  need(watermark===undefined || watermark>=time,'Watermark precedes observed data')
  for(const queue of active.values()) for(const v of queue) {
    if(time>v.due || (watermark!==undefined && watermark>=v.due)) expired.push(v.sequence)
    else pending.push(v.sequence)
  }
  return {matches,cancelled,unmatched,expired,pending,pin:digest([events,names,within,watermark,consume]),
    decision:expired.length || unmatched.length?'violated':pending.length || !starts?'review':'satisfied'}
}
