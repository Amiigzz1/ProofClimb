// Combine learned prerequisites, process edges and declared cycles.
// This planner sees the trusted pilot only. The candidate stays outside.
import { need, digest } from './progress.mjs'
import { generate } from './continuity.mjs'
import { searchCommands } from './command-search.mjs'
import { mineLog } from './process-log.mjs'

const uniq=a=>[...new Set(a)]
const cost=p=>p.steps.length+(p.lane==='fresh'?0:p.prefix.length)
const identity=p=>JSON.stringify([p.lane,p.lane==='fresh'?[]:p.prefix,p.steps])
export function workflowPlan(report, options={}) {
  const {reference,commands,events,retain,required=[],maxPaths=768,maxActions=7200}=options
  need(Object.keys(options).every(k=>['commands','reference','events','retain','required','maxPaths','maxActions'].includes(k)) &&
    Number.isSafeInteger(maxPaths) && maxPaths>0 && maxPaths<=1024 &&
    Number.isSafeInteger(maxActions) && maxActions>0 && maxActions<=12288,
    'Use known workflow options within 1024 paths and 12288 actions')
  const {policy,pilot,guided}=report
  const base=generate(policy)
  need(report.decision==='proposed' && base.plan_sha256===report.plan && pilot && guided &&
    report.processPin===digest([report.plan,pilot,guided]),
    'Start with a proposed, unchanged inference with guidance')
  const {actions,motifs=[],transfers=[]}=policy.explore
  const {facts,readers}=pilot
  const count=retain ?? base.paths.length
  need(Number.isSafeInteger(count) && count>=0 && count<=base.paths.length &&
    Array.isArray(required) && required.length<=128,'Check retained paths and required examples')
  const paths=base.paths.slice(0,count)
  let spent=paths.reduce((n,p)=>n+cost(p),0)
  need(spent<=maxActions && paths.length<=maxPaths,'Raise the budget to preserve controls')
  const seen=new Set(paths.map(identity))
  const groups=new Map(), omitted=new Map()
  function proposal(rule,steps,prefix=[],lane='fresh') {
    need(['fresh','resume','rebuild','rollback'].includes(lane) &&
      (lane!=='rollback' || policy.rollback) && Array.isArray(prefix) && Array.isArray(steps) &&
      (lane==='fresh' ? !prefix.length : prefix.length) && steps.length &&
      [...prefix,...steps].every(a=>actions.includes(a)),'Use known actions, a lane and a suitable cut')
    const item={mutation:rule,lane,prefix,steps}
    const id=identity(item)
    if(seen.has(id)) return
    seen.add(id)
    const queue=groups.get(rule) ?? []
    if(steps.length>96 || prefix.length>64 || queue.length>=128) {
      need(rule!=='required','Split long required examples')
      omitted.set(rule,(omitted.get(rule)??0)+1)
      return
    }
    queue.push(item)
    groups.set(rule,queue)
  }
  for(const p of required) proposal('required',p.steps,p.prefix,p.lane)
  // Fresh paths include their setup in steps already. Keep prior inferred
  // journeys in the smaller diagnostic profile before adding new families.
  for(const p of base.paths.slice(count)) if(p.lane==='fresh') proposal('prior',p.steps)
  // Preserve a short import, replay and export check for each distinct prior cut.
  for(const p of base.paths.slice(count)) if(p.lane!=='fresh')
    proposal('prior-'+p.lane,p.steps.slice(0,1),p.prefix,p.lane)
  const histories=policy.histories.map(h=>h.prefix.concat(h.steps))
  const model=mineLog(events ?? histories.flatMap((seq,i)=>seq.map((action,sequence)=>({caseId:String(i),action,sequence}))))
  need(model.edges.every(e=>actions.includes(e.from)&&actions.includes(e.to)) &&
    model.starts.every(([a])=>actions.includes(a)),'Map event activities to the action vocabulary')
  need(reference || !commands,'Supply a trusted command model')
  const exploration=reference?searchCommands(model,actions,reference,commands):null
  const periods=new Map(guided.periods)
  const axes=[...periods.keys()]
  const clocks=uniq(motifs.flatMap(m=>m.delays??[]))
  const delays=clocks.length?clocks:pilot.clocks.map(c=>c.action)
  const views=readers.slice(0,3)
  const ops=actions.filter(a=>!axes.includes(a)&&!delays.includes(a)&&!readers.includes(a))
  const roots=ops.filter(a=>facts.find(f=>f.action===a)?.enabledAfter?.length===0)
  const links=uniq(transfers.map(t=>t.transfer))
  const sessions=motifs.map(m=>[...m.setup,...m.cycle,...(m.finish??[])])
  function put(rule,...parts) {
    const tokens=parts.flat().filter(Boolean)
    if(tokens.length)proposal(rule,tokens)
  }
  function save(rule,prefix,steps) {
    if(policy.rollback && prefix.length && steps.length) proposal(rule,steps,prefix,'rollback')
  }
  if(model.variants.length>24)omitted.set('log-variants',model.variants.length-24)
  if(model.edges.length>64)omitted.set('log-edges',model.edges.length-64)
  for(const {actions:seq} of model.variants.slice(0,24)) {
    put('observed',seq)
    for(const t of links) {
      const at=seq.indexOf(t)
      if(at<0) continue
      const left=seq.slice(0,at+1), right=seq.slice(at+1)
      if(right.length) save('after-transfer',left,right)
      put('repeat-transfer',left,t,right,views)
    }
  }
  for(const f of facts) {
    const pre=f.enabledAfter
    if(!pre?.length || !ops.includes(f.action)) continue
    const op=f.action, ready=pre.concat(op)
    // Vary the population, writer order and save boundary separately.
    if(delays.length) {
      const cut=[...ready,delays[0],op]
      if(policy.rollback) proposal('timed-export',views.length ? views : [op],cut,'rollback')
      proposal('timed-replay',views.length ? views : [op],cut,'rebuild')
      proposal('timed-import',views.length ? views : [op],cut,'resume')
    }
    put('many',pre,pre,op,op,views)
    put('retry',ready,op,views)
    save('after-write',ready,[...pre,...views])
    for(const axis of axes) {
      put('other-clock',ready,axis,delays.at(-1),views)
      put('other-writer',axis,pre,axis,pre,op,op,views)
      put('handover',pre,axis,pre,op,axis,op,views)
      for(const t of delays.slice(0,2)) {
        put('interleave',pre,t,pre,op,views)
        put('two-clocks',axis,pre,t,pre,op,views)
      }
    }
  }
  for(const m of motifs) {
    const {setup:a,cycle:c,finish:f=[],handoff:h=[],undo:u=[],reset:r=[]}=m
    const done=[...a,...c,...f]
    const members=uniq([...a,...c,...h,...f])
    const axis=members.find(t=>periods.has(t))??axes[0]
    const other=axes.filter(t=>t!==axis)
    const first=a.find(t=>ops.includes(t))
    const end=c.at(-1)??a.at(-1)??f[0]
    const wait=m.delays?.at(-1)??delays.at(-1)
    const short=m.delays?.[0]??delays[0]
    const exits=uniq(motifs.flatMap(x=>x.finish??[])).filter(t=>ops.includes(t))
    put('undo-retry',a,c,u,wait,end,f,views)
    put('repeat-cycle',a,c,h,c,h,c,f,views)
    put('history',end,f,done,views)
    put('repeat-last',a,c,end,end,f,views)
    put('resource',a,a,c,c,a,f,views)
    put('slice',a,c,short,f,views)
    put('parallel',a,axis,a,axis,c,f,views)
    put('rollback-order',a,c,r,c,u,f,views)
    if(u.length) save('undo-checkpoint',[...a,...c,...u],[...c,...u,...views])
    if(axis) {
      const back=Array(periods.get(axis)-1).fill(axis)
      put('another-turn',end,f,back,done,views)
      put('round-gap',done,back,done,views)
      put('return-first',a,c,back,end,axis,end,f,views)
      for(const e of exits) {
        put('split-output',a,c,first,e,e,axis,e,views)
        put('joined',a,other,e,short,views)
      }
      for(const move of links) {
        if(first) {
          const crossed=[first,move,axis,first,short].filter(Boolean)
          save('inversion',crossed,[...views,...f])
          put('reserve',first,first,axis,first,back,move,move,views)
          put('mixed-order',first,move,axis,first,c,back,f,views)
        }
        put('exchange',a,c,move,c,move,c,f,views)
        // Replenish a shared resource before repeating an identity after a swap.
        if(wait && a.length>1) put('replenish',a[0],wait,a.slice(1),c,move,c,move,c,views)
        for(const option of other) {
          put('setting',option,a,move,views,f)
          put('setting-after',a,option,move,views,f)
        }
      }
    }
    // Cross two workflows on the same actor, preserving a shared terminal.
    for(const n of motifs) {
      if(n===m)continue
      const stem=n.cycle.slice(0,-1)
      put('splice',a,stem,c,f,views)
      put('join',a,c.slice(0,-1),n.cycle,f,views)
      put('exhaust',a,c[0],c[0],n.cycle,views)
      put('capacity',a,c,n.setup,c,f,views)
      put('joint',n.setup,a,n.cycle,c,f,views)
    }
    // Save a partially processed item after returning it to a queue.
    if(a.length && wait && short) for(const k of ops) {
      save('requeue',[...a,short,k],[a.at(-1),...u,...views])
    }
    for(const k of ops) {
      put('alternate',a,k,c,f,views)
      put('interrupt',a,c,k,f,views)
    }
    for(const option of other) {
      for(const k of ops) put('saturation',first,option,k,k,c,views)
      for(const e of ops) put('second-axis',option,first,c[0],e,short,views)
    }
    for(const root of roots) {
      const load=a.at(-1)
      if(axis) put('tie',root,root,axis,load,axis,load,wait,views)
      for(const t of links) put('two-parties',root,axes,root,short,c,f,views,t)
    }
  }
  // Try rare observed adjacencies first, joining them to a known enabling path.
  for(const e of [...model.edges].sort((a,b)=>a.cases-b.cases||a.count-b.count).slice(0,64)) {
    const pre=facts.find(v=>v.action===e.from)?.enabledAfter ?? []
    put('rare',pre,e.from,e.to,e.from,e.to,views)
    for(const seq of sessions) {
      const i=seq.indexOf(e.to)
      if(i>=0)put('follow',pre,e.from,seq.slice(i),views)
    }
  }
  if(exploration)for(const seq of exploration.paths)put('learned',seq,views)
  function take(item) {
    const n=cost(item)
    if(paths.length===maxPaths || spent+n>maxActions) {
      need(item.mutation!=='required','Raise budget for a required example')
      omitted.set(item.mutation,(omitted.get(item.mutation)??0)+1)
    } else {
      paths.push({...item,id:'probe-'+paths.length})
      spent+=n
    }
  }
  for(const k of ['required','prior']) {
    for(const item of groups.get(k)??[])take(item)
    groups.delete(k)
  }
  for(let i=0;i<128;i++)for(const rows of groups.values())if(rows[i])take(rows[i])
  const plan={base:base.plan_sha256,log:model.pin,exploration,checks:policy.checks,paths,
    retained:count,displaced:base.paths.length-count,spent,omitted:Object.fromEntries(omitted)}
  need(paths.length>0,'No workflow fits the requested budget')
  return structuredClone({...plan,pin:digest(plan)})
}
