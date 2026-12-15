// Generate counterexamples to accidental ordering, save point and locality
// assumptions. Derive all actions from the reference pilot and its workflows.
import { digest, need } from './progress.mjs'
import { generate } from './continuity.mjs'
import { climbWorkflows } from './climb.mjs'
import { workflowPlan } from './process-plan.mjs'

const unique=a=>[...new Set(a)]
const cost=p=>p.steps.length+(p.lane==='fresh'?0:p.prefix.length)
const key=p=>JSON.stringify([p.lane,p.lane==='fresh'?[]:p.prefix,p.steps])
const same=(x,y)=>x.some(k=>y.includes(k))

function contrasts(report) {
  const {pilot,policy,guided}=report
  const {actions,motifs=[],transfers=[]}=policy.explore
  const views=pilot.readers.slice(0,3),axes=guided.periods.map(([a])=>a)
  const clocks=unique(motifs.flatMap(m=>m.delays??[]))
  const move=unique(transfers.map(v=>v.transfer))
  const undo=unique(motifs.flatMap(m=>m.undo??[]))
  const end=unique(motifs.flatMap(m=>m.finish??[]))
  const declared=unique(motifs.flatMap(m=>[...m.setup,...m.cycle]))
  const active=pilot.facts.filter(f=>f.writes.length && !axes.includes(f.action) &&
    !views.includes(f.action) && !clocks.includes(f.action))
  const creators=active.filter(f=>!f.enabledAfter?.length &&
    (f.grows.length || declared.includes(f.action)) && !move.includes(f.action)).slice(0,6)
  const result=new Map(),seen=new Set()
  let overflow=0
  function add(rule,lane,prefix,steps) {
    if(!steps.length || (lane!=='fresh' && !prefix.length) || (lane==='rollback'&&!policy.rollback))return
    const item={lane,prefix,steps,mutation:'chronology-'+rule}
    const k=key(item)
    if(seen.has(k))return
    seen.add(k)
    const group=result.get(rule)??[]
    if(group.length>=96 || prefix.length>64 || steps.length>96) {overflow++;return}
    need(prefix.concat(steps).every(a=>actions.includes(a)),'Map each inferred operation to a declared action')
    group.push(item)
    result.set(rule,group)
  }
  function now(rule,seq) { add(rule,'fresh',[],seq.concat(views)) }
  function cut(rule,lane,prefix,seq) { add(rule,lane,prefix,seq.concat(views)) }

  // Compare alternate writers of a common collection. At restoration, force
  // a later operation to consume the most recent element, not only the total.
  for(const [i,f] of active.entries())for(const g of active.slice(i+1)) {
    if(!same(f.grows,g.grows))continue
    for(const [a,b] of [[f,g],[g,f]]) {
      const prefix=[...(a.enabledAfter??[]),a.action,b.action]
      for(const op of unique([...undo,...move,...end]).slice(0,6)) {
        cut('last-writer','resume',prefix,[op])
        cut('journal-order','rebuild',prefix,[op])
      }
    }
  }
  for(const left of creators)for(const right of creators) {
    if(!same(left.writes,right.writes))continue
    const a=left.action,b=right.action
    for(const m of move) {
      if(a!==b) {
        // A shared cap may be exhausted between attachments to two items.
        const attached=[a,m,b,m]
        cut('split-export','rollback',attached,[])
        cut('split-import','resume',attached,end.slice(0,1))
        now('split-claim',[...attached,...end])
      }
      for(const axis of axes.slice(0,4)) {
        const back=Array(guided.periods.find(([t])=>t===axis)[1]-1).fill(axis)
        const separate=[a,axis,b]
        if(a===b) {
          for(const consume of unique([...end,...declared,...undo]).filter(t=>!axes.includes(t)&&!views.includes(t))) {
            // Tied priorities with the opposite arrival order after a transfer.
            now('tie-break',[...separate,...back,m,axis,consume])
            now('serve-both',[...separate,m,...back,consume,consume])
          }
        } else {
          const origin=[axis,a,...back,b]
          for(const drop of undo) {
            cut('merge-undo','resume',origin,[m,axis,drop])
            cut('merge-replay','rebuild',origin,[m,axis,drop])
          }
          // An apparently full peer may have capacity after a partial removal.
          for(const n of [3,2,4,1]) {
            const fill=Array(n).fill(b)
            now('fragment',[a,axis,...fill,m,...back,m])
            now('partial',[a,axis,...fill,...undo.slice(0,1),...back,m])
          }
        }
      }
      if(a!==b) for(const release of undo)for(const t of clocks)for(const u of clocks) {
        // Carry accrued effects through a return after intervening work.
        const queued=[a,b,m,m,t,u]
        now('accrual',[...queued,release])
        cut('aged-return','resume',queued,[release])
      }
    }
  }
  // Move the storage cut through normal and reversed cycles, including
  // a later correction after another writer or a delay.
  for(const m of motifs) {
    const {setup,cycle,finish=[],reset=[],handoff=[],undo:cancel=[]}=m
    const rev=cycle.slice().reverse()
    const late=unique([...clocks,...handoff])
    const head=setup.concat(cycle)
    for(const seq of [cycle,rev]) {
      const pre=setup.concat(seq)
      cut('restore','resume',pre,[...cancel,...finish])
      cut('reverse-log','rebuild',pre,[...cancel,...finish])
      cut('export','rollback',pre,[...cancel,...finish])
      for(const gap of late) {
        now('late-correction',[...pre,gap,...cancel,...reset,...cycle,...finish])
        cut('displaced','resume',[...pre,gap],[...handoff,...cancel,...finish])
      }
    }
    for(const t of move) {
      now('round-trip',[...head,t,...reset,t,...cycle,...finish])
      for(const a of axes) {
        now('new-owner',[...head,t,a,...setup,t,a,...finish])
        cut('cross-owner','rollback',[...head,t,a,...setup],[...cancel,...finish])
      }
    }
    for(const n of motifs)if(n!==m) {
      const gap=[...n.setup,...n.cycle,...(n.finish??[])]
      now('interrupted',[...head,...gap,...cancel,...cycle,...finish])
      cut('late-read','resume',head,[...gap,...cancel,...finish])
      cut('late-replay','rebuild',head,[...gap,...cancel,...finish])
    }
  }
  // A transfer alone still provides a before/after pair and two readers.
  for(const t of transfers) {
    const setup=Array.isArray(t.setup)?t.setup:[t.setup]
    const shifted=[...setup,t.transfer]
    cut('after-shift','resume',shifted,[t.to,t.transfer,t.from])
    cut('after-log','rebuild',shifted,[t.from,t.transfer,t.to])
    cut('after-export','rollback',shifted,[t.to,t.from])
    now('interleaved-reads',[...setup,t.from,t.transfer,t.to,...setup,t.transfer,t.from])
  }
  return {groups:[...result.values()],overflow}
}

export function chronologyPlan(report,reference,options={}) {
  const {climb,diagnostic=false,limit=diagnostic?64:192,events,required=[]}=options
  need(Object.getPrototypeOf(options)===Object.prototype &&
    Reflect.ownKeys(options).every(k=>['climb','diagnostic','limit','events','required'].includes(k)) &&
    typeof diagnostic==='boolean' && Number.isSafeInteger(limit) && limit>=0 && limit<=256 &&
    reference && typeof reference.step==='function','Check chronology options')
  const source=diagnostic?generate(report.policy).paths:[]
  const requiredPrefix=source.findLastIndex(p=>p.mutation==='original')+1
  const retain=Math.max(requiredPrefix,report.carriedPaths || Math.min(240,source.length))
  need(climb===undefined || !diagnostic && climb && typeof climb==='object','Use climb only on a complete plan')
  const generated=workflowPlan(report,{reference,events,required,...(diagnostic?
    {retain,maxActions:4000,maxPaths:480}:{})})
  const base=climb===undefined?generated:climbWorkflows(generated,generated.pin,reference,climb)
  const {pin,...input}=base
  const {groups,overflow}=contrasts(report)
  const limitPaths=diagnostic?480:climb?.maxPaths??1024,limitActions=diagnostic?4000:climb?.maxActions??12288
  const paths=[],ids=new Set(),seen=new Set()
  let spent=0,added=0,omitted=overflow
  const keep=p=>{
    if(paths.length>=limitPaths || spent+cost(p)>limitActions)return false
    paths.push(p);spent+=cost(p);ids.add(p.id);seen.add(key(p))
    return true
  }
  // A complete pass is strictly additive. A diagnostic pass may replace
  // optional tests, never the protected prefix or explicit regression examples.
  for(const [i,p] of base.paths.entries())if(!diagnostic || i<base.retained ||
      p.mutation==='required' || p.mutation==='prior' || p.mutation==='prior-rollback')need(keep(p),'Protected workflow exceeds budget')
  for(let i=0;i<96;i++)for(const group of groups) {
    const p=group[i]
    if(!p || seen.has(key(p)))continue
    if(added>=limit || !keep({...p,id:'chronology-'+added}))omitted++
    else added++
  }
  const displaced=[]
  for(const p of base.paths)if(!ids.has(p.id)) {
    if(seen.has(key(p)) || !keep(p))displaced.push(p.id)
  }
  const result={...input,paths,spent,chronology:{pin,diagnostic,added,omitted,displaced}}
  return {...result,pin:digest(result)}
}
