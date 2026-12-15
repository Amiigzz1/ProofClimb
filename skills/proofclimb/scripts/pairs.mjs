// Evaluate a declared relation on two separate executions. The relation is
// supplied by a reviewer, never inferred from matching outputs alone.
import { isDeepStrictEqual as equal } from 'node:util'
import { digest, need } from './progress.mjs'
import { checked } from './transitions.mjs'
import { label, shape } from './witness.mjs'

const tokens = list=>Array.isArray(list) && list.length>=1 && list.length<=64 && [...list].every(label)
function copy(value) {
  const result = checked(value)
  need(Buffer.byteLength(JSON.stringify(result))<=65536,'Supply JSON observations of at most 64 KiB')
  return result
}
function flag(value) {
  need(typeof value==='boolean','Use a synchronous Boolean predicate')
  return value
}

export function checkPairs(pairs,run,holds,applies=()=>true) {
  need(Array.isArray(pairs) && pairs.length && pairs.length<=256 &&
    [run,holds,applies].every(f=>typeof f==='function'),'Supply 1 to 256 pairs and trusted callbacks')
  const seen = new Set()
  const cases = Array.from(pairs,pair=>{
    shape(pair,['id','source','followup'],'relation case')
    const {id,source,followup} = pair
    need(label(id) && !seen.has(id) && tokens(source) && tokens(followup) && !equal(source,followup),
      'Use unique case names and distinct sequences of 1 to 64 actions')
    seen.add(id)
    return {id,source:[...source],followup:[...followup]}
  })
  const results = []
  for (const pair of cases) {
    const {source,followup} = pair
    const context = ()=>structuredClone(pair)
    const eligible = ()=>flag(applies(context()))
    const first = eligible()
    if (first!==eligible()) {
      results.push({...pair,status:'unstable'})
      continue
    }
    if (!first) {
      results.push({...pair,status:'skipped'})
      continue
    }
    const execute = actions=>copy(run([...actions]))
    const left = execute(source), right = execute(followup)
    const again = execute(followup), last = execute(source)
    const test = ()=>flag(holds(structuredClone(left),structuredClone(right),context()))
    let status = 'unstable'
    if (equal(left,last) && equal(right,again)) {
      const accepted = test()
      if (accepted===test()) status = accepted ? 'satisfied' : 'violated'
    }
    results.push({...pair,status,outputs:[left,right,again,last].map(x=>digest(x))})
  }
  const count = status=>results.filter(r=>r.status===status).length
  const failed = count('violated'), skipped = count('skipped'), unstable = count('unstable')
  return {decision:failed?'violated':unstable||skipped?'review':'satisfied',
    checked:count('satisfied')+failed,failed,unstable,skipped,results,pin:digest(results)}
}
