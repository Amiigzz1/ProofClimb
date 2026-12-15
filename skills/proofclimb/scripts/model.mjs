// Exhaust a small, explicitly provided transition system. The JSON state must
// contain every input to the next decision, including any relevant history.
import { digest, need } from './progress.mjs'
import { checked } from './transitions.mjs'
import { label } from './witness.mjs'

const valid = (n,lo,hi)=>Number.isSafeInteger(n) && n>=lo && n<=hi
const flag = b=>{ need(typeof b==='boolean','Use a synchronous Boolean check'); return b }

export function checkModel(model,options={}) {
  need(model && Object.keys(model).every(k=>['initial','actions','step','invariant','edge'].includes(k)) &&
    Array.isArray(model.actions) && valid(model.actions.length,1,64) &&
    [...model.actions].every(label) && new Set(model.actions).size===model.actions.length &&
    [model.initial,model.step,model.invariant].every(f=>typeof f==='function') &&
    (model.edge===undefined || typeof model.edge==='function'),'Supply a finite model and distinct actions')
  need(options && Object.getPrototypeOf(options)===Object.prototype &&
    Object.keys(options).every(k=>['depth','budget'].includes(k)),'Use model depth and budget only')
  const {depth=16,budget=4096} = options
  need(valid(depth,1,64) && valid(budget,1,32768),'Use depth 1 to 64 and budget 1 to 32768')
  const actions = [...model.actions]
  const execute = ()=>{
    const queue = [], seen = new Set(), trace = []
    let size = 0, spent = 0, boundary = 0
    const key = state=>JSON.stringify(state)
    function enqueue(state,path) {
      const k = key(state)
      if (seen.has(k)) return
      size+=Buffer.byteLength(k)
      need(size<=16*1024*1024,'Split the model into smaller state spaces')
      seen.add(k)
      queue.push({state,path})
    }
    function finish(decision,reason,witness=null) {
      return {decision,reason,witness,states:seen.size,transitions:spent,boundary,depth,budget,pin:digest([actions,depth,budget,decision,reason,witness,trace])}
    }
    const first = checked(model.initial())
    enqueue(first,[])
    trace.push(digest(first))
    if (!flag(model.invariant(structuredClone(first)))) return finish('violated','state',[])
    for (const {state,path} of queue) {
      if (path.length===depth) { boundary++; continue }
      for (const action of actions) {
        if (spent===budget) return finish('review','budget')
        const to = checked(model.step(structuredClone(state),action))
        spent++
        const next = path.concat(action)
        trace.push(digest([action,to]))
        // Check a transition even when it closes a loop on a known state.
        if (model.edge && !flag(model.edge(structuredClone(state),action,structuredClone(to))))
          return finish('violated','edge',next)
        if (!seen.has(key(to))) {
          enqueue(to,next)
          if (!flag(model.invariant(structuredClone(to)))) return finish('violated','state',next)
        }
      }
    }
    return boundary ? finish('review','depth') : finish('satisfied','exhausted')
  }
  const result = execute()
  need(digest(result)===digest(execute()),'Model replay changed')
  return {...result,executions:2}
}
