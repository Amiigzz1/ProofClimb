import { digest, need } from './progress.mjs'
import { checked } from './transitions.mjs'

// Extend a trace on a trusted model. Prioritize observed continuations, but
// include off-graph actions too. Count and retain refusals unless explicitly
// excluded by the caller's precondition.
export function searchCommands(model, vocabulary, reference,options={}) {
  need(Object.getPrototypeOf(options)===Object.prototype && Reflect.ownKeys(options).every(k=>['budget','enabled'].includes(k)),'Unknown discovery option')
  const {budget=256,enabled}=options
  need(Number.isSafeInteger(budget) && budget>=1 && budget<=2048 &&
    Array.isArray(vocabulary) && vocabulary.length>0 && vocabulary.length<=64 &&
    vocabulary.every(t=>typeof t==='string' && t.length && t.length<=128) &&
    (enabled===undefined || typeof enabled==='function'),'Check action, budget and guard')
  const edges=new Map()
  for(const {from,to} of [...model.edges].sort((a,b)=>a.cases-b.cases)) {
    const list=edges.get(from)??[]
    if(vocabulary.includes(to))list.push(to)
    edges.set(from,list)
  }
  function run() {
    const initial=checked(reference.initial())
    const seeds=model.variants.slice(0,12).map(x=>x.actions.slice(0,10))
    const work=[{state:initial,steps:[]}]
    const history=[], discovered=new Set(), paths=[]
    let at=0,trials=0,skipped=0,bytes=0
    function take(state,action,steps) {
      trials++
      if(enabled) {
        const ok=enabled(structuredClone(state),action)
        need(typeof ok==='boolean','Return a Boolean command guard')
        if(!ok) {skipped++; history.push([action,false]);return}
      }
      const next=checked(reference.step(structuredClone(state),action))
      need(Object.hasOwn(next,'state') && Object.hasOwn(next,'effect'),'Invalid command result')
      const writes=Object.keys(next.state).filter(k=>JSON.stringify(state[k])!==JSON.stringify(next.state[k]))
      const key=digest([steps.at(-1),action,writes,next.effect])
      const longer=steps.concat(action)
      history.push([key,digest(next)])
      if(!discovered.has(key) && paths.length<96 && longer.length>=2) {
        paths.push(longer)
        bytes+=Buffer.byteLength(JSON.stringify(next))
        if(bytes<=8388608 && longer.length<12) work.push({state:next.state,steps:longer})
      }
      discovered.add(key)
      return next.state
    }
    for(const seq of seeds) {
      let state=initial
      const done=[]
      for(const action of seq) {
        if(trials>=budget || !vocabulary.includes(action))break
        state=take(state,action,done)
        if(state===undefined)break
        done.push(action)
      }
    }
    while(at<work.length && trials<budget) {
      const {state,steps}=work[at++]
      const outgoing=edges.get(steps.at(-1))??[]
      for(const action of new Set([...outgoing,...vocabulary])) {
        if(trials>=budget)break
        take(state,action,steps)
      }
    }
    return {paths,trials,skipped,features:discovered.size,pin:digest(history),
      capped:trials>=budget || paths.length>=96 || bytes>8388608 || model.variants.length>12 ||
        model.variants.some(v=>v.actions.length>10)}
  }
  const first=run()
  need(digest(first)===digest(run()),'Command discovery changed on replay')
  return {...first,passes:2}
}
