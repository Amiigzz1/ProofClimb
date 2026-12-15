// Enumerate interleavings of explicit atomic steps on a disposable model.
// Actor order is observable even when two actors use the same action label.
import { need } from './progress.mjs'
import { label, shape } from './witness.mjs'

const range = (n,lo,hi)=>Number.isSafeInteger(n) && n>=lo && n<=hi
const object = x=>x!==null && typeof x==='object' && [Object.prototype,null].includes(Object.getPrototypeOf(x))
const pair = x=>Array.isArray(x) && x.length===2

function prepare(actors,options) {
  need(object(actors),'Supply actor names mapped to their ordered actions')
  const names = Object.keys(actors).sort()
  need(range(names.length,1,8) && names.length===Reflect.ownKeys(actors).length &&
    names.every(label),'Use 1 to 8 actor labels')
  const tokens = names.map(name=>{
    const list = actors[name]
    need(Array.isArray(list) && range(list.length,1,32) && [...list].every(label),'Use nonempty lists of action labels')
    return [...list]
  })
  const length = tokens.reduce((n,list)=>n+list.length,0)
  need(length<=32,'Use up to 32 actions in all')
  need(object(options) && Reflect.ownKeys(options).every(k=>['seed','limit','budget','maxSwitches','before'].includes(k)),
    'Unexpected scheduling option')
  const {seed=0,limit=32,budget=4096,maxSwitches=length-1,before=[]} = options
  need(range(seed,0,0xffffffff) && range(limit,1,256) && range(budget,1,65536) && range(maxSwitches,0,31),
    'Use a uint32 seed, limit 1 to 256, budget 1 to 65536 and 0 to 31 switches')
  need(Array.isArray(before) && before.length<=128,'Use up to 128 precedence constraints')
  function event(item) {
    need(pair(item),'Use [actor, index] for each event')
    const i = names.indexOf(item[0])
    need(i>=0 && range(item[1],0,tokens[i].length-1),'Invalid actor or action index')
    return [i,item[1]]
  }
  const waits = tokens.map(list=>list.map(()=>[]))
  for (const edge of before) {
    need(pair(edge),'Use [earlier, later] for each precedence constraint')
    const [i,j] = event(edge[1])
    waits[i][j].push(event(edge[0]))
  }
  const ready = (cursor,i)=>cursor[i]<tokens[i].length &&
    waits[i][cursor[i]].every(([a,b])=>cursor[a]>b)
  // Check for cycles even when a tiny search budget would stop before the conflict.
  const cursor = names.map(()=>0)
  for (let step=0;step<length;step++) {
    const i = names.findIndex((_,k)=>ready(cursor,k))
    need(i>=0,'Cyclic precedence constraints')
    cursor[i]++
  }
  return {names,tokens,ready,length,seed,limit,budget,maxSwitches}
}

export function schedules(actors,options={}) {
  const {names,tokens,ready,length,seed,limit,budget,maxSwitches} = prepare(actors,options)
  const order = names.map((_,i)=>i)
  let state = seed
  for (let n=order.length;n>1;n--) {
    state = (Math.imul(state,1664525)+1013904223)>>>0
    const j = Math.floor(state*n/4294967296)
    const last = order[n-1]
    order[n-1] = order[j]
    order[j] = last
  }
  const cases = []
  let spent = 0, stopped = null

  // Each first actor has a depth-first traversal. Alternate preferences for
  // continuing the same actor and switching so small samples include both.
  function* walk(first,alternate) {
    const cursor = names.map(()=>0), path = [], steps = []
    function* visit(i,switches) {
      if (stopped || !ready(cursor,i)) return
      // Each other unfinished actor must be selected at least once more.
      let minimum = switches
      for (const k of order) if (k!==i && cursor[k]<tokens[k].length) minimum++
      if (minimum>maxSwitches) return
      if (spent===budget || cases.length===limit) {
        stopped = spent===budget ? 'budget' : 'limit'
        return
      }
      spent++
      path.push(names[i])
      steps.push(tokens[i][cursor[i]++])
      if (steps.length===length) yield {actors:[...path],steps:[...steps],switches}
      else {
        if (!alternate) yield* visit(i,switches)
        for (const k of order) if (k!==i) yield* visit(k,switches+1)
        if (alternate) yield* visit(i,switches)
      }
      cursor[i]--
      steps.pop()
      path.pop()
    }
    yield* visit(first,0)
  }
  const streams = order.filter(i=>ready(names.map(()=>0),i)).map((i,k)=>walk(i,k%2===1))
  while (streams.length && !stopped) {
    const stream = streams.shift()
    const next = stream.next()
    if (!next.done) {
      cases.push(next.value)
      streams.push(stream)
    }
  }
  return {cases,spent,complete:stopped===null,stopped,seed,budget,limit,maxSwitches}
}

// Validate the entire saved order against today's action lists and constraints.
// This never executes model code. Check expected observations independently.
export function replaySchedule(actors,saved,options={}) {
  const {names,tokens,ready,length,maxSwitches} = prepare(actors,options)
  shape(saved,['actors','steps','switches'],'saved schedule')
  need(Array.isArray(saved.actors) && saved.actors.length===length &&
    Array.isArray(saved.steps) && saved.steps.length===length,'Expected a complete schedule')
  const cursor = names.map(()=>0)
  let switches = 0
  for (let j=0;j<length;j++) {
    const i = names.indexOf(saved.actors[j])
    need(i>=0 && ready(cursor,i) && tokens[i][cursor[i]]===saved.steps[j],'Schedule diverged at step '+j)
    if (j && saved.actors[j]!==saved.actors[j-1]) switches++
    cursor[i]++
  }
  need(switches===saved.switches && switches<=maxSwitches,'Invalid number of actor switches')
  return {actors:[...saved.actors],steps:[...saved.steps],switches}
}
