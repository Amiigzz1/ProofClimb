// Offline example with simulated roles. Separate runs in this process do not establish independence.
import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'
import { digest } from '../../skills/proofclimb/scripts/progress.mjs'
import { compare,pin,referenceTrace,rehearse } from '../../skills/proofclimb/scripts/restore.mjs'

// The audited source journal and ledger are independent of the damaged export.
const journal = [
  {seq:1,id:'start',version:1,action:'open'},
  {seq:2,id:'first',version:2,action:'earn'},
  {seq:3,id:'switch',version:2,action:'transfer'}
]
const ledger = {holder:'east',west:1,east:0}
const steps = ['read-west','read-east','spend','read-west','read-east']

const oracle = {
  snapshot:s=>({...s}),resume:s=>({...s}),
  step(s,action) {
    if (action==='spend') {
      const allowed = s[s.holder]>0
      return {state:{...s,[s.holder]:s[s.holder]-Number(allowed)},effect:allowed}
    }
    return {state:s,effect:action==='read-east' ? s.east : s.west}
  },
  observe:(state,effect)=>({total:state.east+state.west,effect})
}

export function example() {
  return {
    version:1,snapshot:{holder:'east',west:0,east:1},events:structuredClone(journal),
    expected:structuredClone(ledger),steps:[...steps],
    control:{count:journal.length,versions:[1,2],log_sha256:digest(journal),
      trace_sha256:referenceTrace(oracle,ledger,steps)}
  }
}

export function desks() {
  function rebuild(events) {
    const s = {holder:'west',west:0,east:0}
    for (const event of events) {
      if (event.action==='transfer') s.holder = s.holder==='east' ? 'west' : 'east'
      else if (event.action==='earn' && event.version===2) s[s.holder]++
      else if (event.action!=='open') throw new Error('Unsupported event')
    }
    return s
  }
  return {
    resume:s=>({...s}),snapshot:s=>({...s}),rebuild,
    step(s,token) {
      if (token==='spend') {
        const canSpend = s[s.holder]!==0
        if (canSpend) s[s.holder]--
        return {state:s,effect:canSpend}
      }
      if (!['read-east','read-west'].includes(token)) throw new Error('Unsupported action')
      return {state:s,effect:s[token.slice(5)]}
    },
    observe:(s,effect)=>({total:s.west+s.east,effect}),
    migrate:(_snapshot,events)=>rebuild(events),
    rollback:(_output,backup)=>backup
  }
}

export function trial() {
  const archive = example()
  const frozen = pin(archive).pin
  const collect = actor=>rehearse(archive,frozen,{
    actor,execution:actor+'-run',revision:digest(readFileSync(new URL(import.meta.url))),
    environment:digest([process.version,process.platform,process.arch])
  },desks())
  return compare(archive,frozen,collect('author'),collect('repeat'))
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const result = trial()
  console.log(JSON.stringify({scope:'Synthetic data and simulated roles',result},null,2))
  if (result.decision!=='repairable') process.exitCode=1
}
