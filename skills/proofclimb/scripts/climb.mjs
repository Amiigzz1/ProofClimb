// Optional, additive search. No variant, observed failure or score from a
// comparison is an input. Only the reference supplies transition feedback.
import { need, digest } from './progress.mjs'
import { canonical } from './reconciliation.mjs'

const normalized=value=>Array.isArray(value) ? ['list',Math.min(3,value.length)] :
  value===null ? 'null' : typeof value==='number'?Math.sign(value):
    typeof value==='object' ? Object.keys(value).sort() : String(value).slice(0,64)
const key=p=>JSON.stringify([p.lane,p.lane==='fresh'?[]:p.prefix,p.steps])
const sequence=p=>p.lane==='fresh'?p.steps:p.prefix.concat(p.steps)

export function climbWorkflows(input,pin,reference,options={}) {
  const {pin:stored,...base}=input
  need(pin===stored && digest(base)===pin && base.paths.length>0,'Check the starting plan pin')
  const {seed=1,rounds=6,width=32,patience=2,budget=4096,maxPaths=1024,maxActions=12288}=options
  const valid=(v,a,b)=>Number.isSafeInteger(v)&&v>=a&&v<=b
  need(Object.getPrototypeOf(options)===Object.prototype &&
    Reflect.ownKeys(options).every(k=>['seed','rounds','width','patience','budget','maxPaths','maxActions'].includes(k)) &&
    valid(seed,0,0xffffffff) && valid(rounds,1,16) && valid(width,1,64) && valid(patience,1,16) &&
    valid(budget,1,8192) && valid(maxPaths,base.paths.length,1024) && valid(maxActions,base.spent,12288),
    'Check the climb budget or split this plan')
  const pool=base.paths.map(sequence)
  const actions=[...new Set(pool.flat())]
  const lanes=[...new Set(base.paths.map(p=>p.lane))]
  need(actions.length && base.paths.reduce((n,p)=>n+sequence(p).length,0)===base.spent,'Check the original step count')
  function run() {
    let x=seed
    const random=n=>{x=(Math.imul(x,1664525)+1013904223)>>>0;return Math.floor(n*x/4294967296)}
    const pick=items=>items[random(items.length)]
    let spent=base.spent, visits=0, idle=0, reason='rounds', retained=0
    const used=new Set(base.paths.map(key)), marks=new Set(), chosen=[], history=[], pins=[]
    const cache=new Map()
    // Cache detached prefixes only within a single deterministic pass.
    function classify(seq) {
      let state=reference.initial()
      const tokens=[], features=[]
      for(const token of seq) {
        tokens.push(token)
        const k=JSON.stringify(tokens)
        let entry=cache.get(k)
        if(!entry) {
          if(visits>=budget || retained>=8388608)return null
          const next=reference.step(structuredClone(state),token)
          need(next && Object.hasOwn(next,'effect') && Object.hasOwn(next,'state'),'Invalid reference transition')
          const row=canonical(reference.observe(structuredClone(next.state),structuredClone(next.effect)))
          const label=Object.entries(row).map(([name,v])=>[name,normalized(v)])
          const raw=JSON.stringify([row,next.state])
          need(raw.length<=131072,'Use small reference observations')
          retained+=Buffer.byteLength(raw)+Buffer.byteLength(k)
          entry={state:structuredClone(next.state),mark:digest([tokens.at(-2),token,label])}
          pins.push(digest([k,raw]))
          cache.set(k,entry)
          visits++
        }
        features.push(entry.mark)
        state=entry.state
      }
      return [...new Set(features)]
    }
    let parents=pool
    // A reference sample establishes the initial novelty set. It is not a
    // measurement of total coverage on the prior suite.
    for(let i=0;i<Math.min(width,pool.length);i++) {
      const labels=classify(pool[Math.floor(i*pool.length/width)])
      if(!labels)break
      for(const v of labels)marks.add(v)
    }
    for(let round=1;round<=rounds;round++) {
      const candidates=[], reservoir=marks.size
      let blocked=false
      for(let n=0;n<width*3;n++) {
        const a=pick(n%3?parents:pool), b=pick(pool)
        const at=random(a.length), to=at+1+random(a.length-at)
        const piece=a.slice(at,to)
        const edits=[[],[pick(actions)],piece.concat(piece),[...piece].reverse(),
          b.slice(0,1+random(b.length)),[pick(actions),...piece]]
        const seq=a.slice(0,at).concat(pick(edits),a.slice(to))
        if(seq.length<2 || seq.length>48)continue
        const lane=n%2?'fresh':pick(lanes)
        const cut=lane==='fresh'?0:1+random(seq.length-1)
        const path={mutation:'climb',lane,prefix:seq.slice(0,cut),steps:seq.slice(cut)}
        if(used.has(key(path)))continue
        used.add(key(path))
        const labels=classify(seq)
        if(!labels){blocked=true;break}
        candidates.push({path,seq,labels})
      }
      const winners=[]
      while(winners.length<width && candidates.length) {
        let best=-1,score=0
        for(const [i,{seq,labels}] of candidates.entries()) {
          if(spent+seq.length>maxActions)continue
          const value=labels.filter(v=>!marks.has(v)).length/seq.length
          if(value>score){best=i;score=value}
        }
        if(best<0 || base.paths.length+chosen.length>=maxPaths)break
        const [{path,labels,seq}]=candidates.splice(best,1)
        for(const label of labels)marks.add(label)
        winners.push(seq)
        chosen.push({...path,id:'climb-'+(base.paths.length+chosen.length)})
        spent+=seq.length
      }
      history.push({round,added:winners.length,novel:marks.size-reservoir,spent,visits})
      if(winners.length){parents=winners;idle=0}else idle++
      if(base.paths.length+chosen.length>=maxPaths || maxActions-spent<2){reason='plan-limit';break}
      if(blocked){reason='probe-limit';break}
      if(idle>=patience){reason='plateau';break}
    }
    return {chosen,spent,search:{seed,rounds,width,patience,budget,maxPaths,maxActions,history,reason,visits,
      passes:2,origin:pin,trace:digest(pins)}}
  }
  const result=run()
  need(digest(result)===digest(run()),'Unstable climb replay')
  const plan={...base,paths:base.paths.concat(result.chosen),spent:result.spent,search:result.search}
  return structuredClone({...plan,pin:digest(plan)})
}
