// Reference-free functional checks on trusted offline adapters.
// Every accepted observation is replayed. A mismatch requires review.
import { performance } from 'node:perf_hooks'
import { isDeepStrictEqual as same } from 'node:util'
import { digest, need } from './progress.mjs'
import { canonical } from './reconciliation.mjs'

const word=(s,n)=>typeof s==='string' && s.trim() && s.length<=n
const integer=(n,a,b)=>Number.isSafeInteger(n) && n>=a && n<=b
const keys=(input,list)=>input && Object.getPrototypeOf(input)===Object.prototype &&
  Reflect.ownKeys(input).every(k=>list.includes(k))
const defaults={seed:1,controls:4,batch:8,warmup:2,patience:2,restarts:1,
  maxUnits:1024,maxMs:30000,minYield:0.01,mode:'adaptive',completeDisputes:true}

function prepare(studies,revision,options) {
  need(typeof revision==='string' && /^[0-9a-f]{64}$/.test(revision) && Array.isArray(studies) && integer(studies.length,1,64),
    'Pin code, configuration and dependencies by SHA-256 and supply 1 to 64 studies')
  need(keys(options,Object.keys(defaults)),'Unknown budget option')
  const config={...defaults,...options}
  const {seed,controls,batch,warmup,patience,restarts,maxUnits,maxMs,minYield,mode}=config
  need(typeof config.completeDisputes==='boolean' && integer(seed,0,0xffffffff) && integer(controls,1,32) && integer(batch,1,64) &&
    integer(warmup,1,16) && integer(patience,1,16) && integer(restarts,0,8) &&
    integer(maxUnits,1,10000000) && integer(maxMs,1,3600000) &&
    typeof minYield==='number' && minYield>=0 && minYield<=1 &&
    ['adaptive','fixed'].includes(mode),'Invalid evidence budget')
  const ids=new Set()
  let bytes=0,total=0
  const jobs=Array.from(studies,s=>{
    need(keys(s,['id','source','claim','inputs','observe','units']),'Invalid study fields')
    const {id,source,claim,observe,units=1}=s
    need(word(id,64) && /^[a-z][a-z0-9_-]*$/.test(id) && !ids.has(id) &&
      word(source,1024) && word(claim,1024) && typeof observe==='function' &&
      integer(units,1,100000) && Array.isArray(s.inputs) &&
      integer(s.inputs.length,controls+1,4096),'Use unique, sourced studies with controls and fresh inputs')
    ids.add(id)
    total+=s.inputs.length
    need(total<=16384,'Split the input pool')
    const inputs=canonical(s.inputs)
    const unique=new Set()
    for(const v of inputs) {
      const text=JSON.stringify(v)
      bytes+=Buffer.byteLength(text)
      need(bytes<=8388608 && !unique.has(text),'Split large pools and remove duplicate inputs per study')
      unique.add(text)
    }
    return {id,source,claim,observe,units,inputs}
  })
  const pin=digest(['adaptive-v2',revision,config,jobs.map(({id,source,claim,units,inputs,observe})=>
    [id,source,claim,units,inputs,Function.prototype.toString.call(observe)])])
  return {jobs,pin,config}
}

export function studyPin(studies,revision,options={}) {
  return prepare(studies,revision,options).pin
}

// Shuffled without replacement. A restart changes the remaining order and
// checks the far end of the available input range first.
function shuffle(pool,seed,restart) {
  let x=seed
  if(restart)pool.sort((a,b)=>a-b)
  const edge=restart?pool.pop():undefined
  for(let i=pool.length-1;i>0;i--) {
    x=(Math.imul(x,1664525)+1013904223)>>>0
    const j=Math.floor(x*(i+1)/4294967296)
    const item=pool[j]
    pool[j]=pool[i]
    pool[i]=item
  }
  if(restart)pool.unshift(edge)
}

function sample(job,i) {
  const answer=job.observe(structuredClone(job.inputs[i]))
  need(keys(answer,['left','right','features']) && Object.hasOwn(answer,'left') &&
    Object.hasOwn(answer,'right'),'Return both sides of the relation')
  const {left,right,features}=canonical(answer)
  need(Array.isArray(features) && features.length>=1 && features.length<=16 &&
    features.every(f=>word(f,80)),'Supply stable category labels')
  const snapshot=[left,right,[...new Set(features)].sort()]
  need(Buffer.byteLength(JSON.stringify(snapshot))<=131072,'Split large observations')
  return {hash:digest(snapshot),features:snapshot[2],different:!same(left,right)}
}

function start(job,config) {
  const queue=job.inputs.map((_,i)=>i).slice(config.controls)
  shuffle(queue,config.seed,false)
  return {job,queue,seen:new Set(),records:[],history:[],round:0,stale:0,restarted:0,
    calls:0,spent:0,reason:null,priority:0}
}

// An elapsed limit is cooperative. An in-flight call has to return.
export function exploreEvidence(studies,revision,savedPin,options={}) {
  const begin=performance.now()
  const {jobs,config,pin}=prepare(studies,revision,options)
  need(savedPin===pin,'Study or budget changed after the pin was saved')
  const {controls,batch,seed,maxUnits,maxMs,warmup,patience,restarts,minYield,mode}=config
  const elapsed=()=>performance.now()-begin
  const states=jobs.map(j=>start(j,config))
  let spent=0,sequence=0
  function check(s,i,control) {
    const {job}=s
    const at=()=>elapsed()>=maxMs
    if(at() || spent+job.units*2>maxUnits) {
      s.reason=at()?'time-limit':'unit-limit'
      return 0
    }
    const row={index:i,control,order:sequence++,status:'pending'}
    s.records.push(row)
    const run=()=>{
      spent+=job.units
      s.spent+=job.units
      s.calls++
      return sample(job,i)
    }
    let first,second
    try {
      first=run()
      row.observation=first.hash
      if(at()){s.reason='time-limit';return 0}
      second=run()
      if(at()){s.reason='time-limit';return 0}
    } catch {
      row.status='invalid'
      s.reason='adapter-error'
      return 0
    }
    if(!same(first,second)) {
      row.status='unstable'
      s.reason='unstable'
      return 0
    }
    row.status=first.different?'different':'agreed'
    if(control && first.different) {
      s.reason='control-failed'
      return 0
    }
    const prior=s.seen.size
    // Saturate novelty instead of rewarding a fresh identifier on every row.
    for(const f of first.features)if(s.seen.size<128)s.seen.add(f)
    if(first.different && s.diff===undefined){s.diff=i;return 2}
    return Number(s.seen.size>prior)
  }

  // Give every relation a chance to invalidate its setup first.
  for(let i=0;i<controls;i++)for(const s of states)if(!s.reason)check(s,i,true)
  function advance(s,finishing=false) {
    const initial=s.spent
    let gain=0,taken=0
    for(;taken<batch && s.queue.length && !s.reason;taken++) {
      gain+=check(s,s.queue.shift(),false)
    }
    s.round++
    const units=s.spent-initial
    const rate=units?gain/units:0
    s.priority=rate
    const productive=gain>0 && rate>=minYield
    s.stale=productive?0:s.stale+1
    let decision=productive?'expand':'sample'
    if(!s.reason && !s.queue.length)s.reason='exhausted'
    if(!finishing && !s.reason && mode==='adaptive' && s.round>=warmup && s.stale>=patience) {
      if(s.restarted<restarts) {
        s.restarted++
        shuffle(s.queue,(seed+s.restarted)>>>0,true)
        s.stale=0
        decision='restart'
      } else s.reason='low-yield'
    }
    s.history.push({round:s.round,units,gain,rate,decision:s.reason??(finishing?'follow-up':decision)})
  }
  for(;;) {
    const open=states.filter(s=>!s.reason)
    if(!open.length)break
    // Equal sampling in warmup. After that prefer gain per unit within
    // one round of the least tested relation. No permanent starvation.
    const floor=Math.min(...open.map(s=>s.round))
    const eligible=open.filter(s=>s.round===floor ||
      (mode==='adaptive' && floor>=warmup && s.round===floor+1))
    if(mode==='adaptive' && floor>=warmup)eligible.sort((a,b)=>b.priority-a.priority || a.round-b.round)
    advance(eligible[0])
  }
  // A plateau in category labels can hide repeated disagreements. Give
  // every study its first pass before using spare units on these cases.
  // Offer only whole follow-ups, in increasing order of remaining cost.
  const price=s=>s.queue.length*s.job.units*2
  if(config.completeDisputes && mode==='adaptive') {
    const unresolved=states.filter(s=>s.reason==='low-yield' && s.diff!==undefined)
    for(const s of unresolved.sort((a,b)=>price(a)-price(b))) {
      const units=price(s)
      const accepted=spent+units<=maxUnits && elapsed()<maxMs
      s.followup={units,available:maxUnits-spent,accepted}
      if(!accepted)continue
      s.reason=null
      while(!s.reason)advance(s,true)
    }
  }
  const results=states.map(s=>{
    const {records,job,reason,calls,history}=s
    const checked=records.filter(r=>['agreed','different'].includes(r.status)).length
    const different=records.filter(r=>!r.control && r.status==='different').length
    return {id:job.id,reason,checked,remaining:job.inputs.length-checked,features:s.seen.size,
      calls,units:s.spent,different,first:s.diff??null,followup:s.followup??null,records,history}
  })
  const review=results.some(r=>r.reason!=='exhausted' || r.different)
  const body={pin,revision,config,decision:review?'review':'sample-agreed',spent,results}
  return {...body,receipt:digest(body),elapsedMs:elapsed()}
}
