// In-process diagnostics on trusted synchronous JSON models. Do not use the
// result as an approval receipt. Always run the separate continuity checks.
import { isDeepStrictEqual as equal } from 'node:util'
import { need, digest } from './progress.mjs'
import { canonical, reconcile } from './reconciliation.mjs'

const copy=structuredClone
// Cache only exact observation prefixes on deterministic models. A new trie
// is used per subject and per run. Steps and uncached witnesses still execute.
function answers(app,legacy,path,fields,allow,property,visit,cache) {
  const {lane,prefix,steps}=path
  const reader=lane==='rollback'?legacy:app
  const root=cache && JSON.stringify([lane,lane==='fresh'?[]:prefix])
  let node=cache?.roots.get(root)
  if(cache && !node){node={};cache.roots.set(root,node)}
  let state
  if(lane==='fresh') state=reader.initial()
  else {
    const writer=lane==='rollback'?app:legacy
    let prior=writer.initial()
    for(const token of prefix) prior=writer.step(prior,token).state
    state=lane==='rebuild'?reader.rebuild(copy(writer.log(prior))):reader.resume(copy(writer.snapshot(prior)))
  }
  for(let i=0;i<=steps.length;i++) {
    let effect=null
    const action=i?steps[i-1]:null
    if(i) {
      if(allow) {
        const eligible=allow(copy(state),action,lane)
        need(typeof eligible==='boolean','Use a synchronous Boolean precondition')
        if(!eligible)return 'skipped'
      }
      const next=reader.step(state,action)
      need(next && Object.hasOwn(next,'effect') && Object.hasOwn(next,'state'),'Invalid transition')
      state=next.state
      effect=next.effect
      if(node) {
        node.children??=new Map()
        if(!node.children.has(action))node.children.set(action,{})
        node=node.children.get(action)
      }
    }
    if(node?.row) {
      if(visit(node.row,i,true)===false)return 'different'
      continue
    }
    const row=reader.observe(copy(state),copy(effect))
    need(row && Object.keys(row).length===fields.length && fields.every(k=>Object.hasOwn(row,k)),
      'Missing or unexpected checkpoint fields')
    const observed=canonical(row)
    if(node && cache.remaining>0) {
      cache.remaining-=Buffer.byteLength(JSON.stringify(observed))
      if(cache.remaining>=0)node.row=observed
    }
    let holds=true
    if(property) {
      holds=property({state:copy(state),action,effect:copy(effect),row:copy(observed),lane})
      need(typeof holds==='boolean','Use a synchronous Boolean property')
    }
    if(visit(observed,i,holds)===false) return 'different'
  }
  return 'complete'
}

function difference(expected,actual,fields,holds) {
  const changed=fields.filter(k=>!equal(expected[k],actual[k]))
  const tables=changed.filter(k=>Array.isArray(expected[k])&&Array.isArray(actual[k])).map(field=>({
    field,...reconcile(expected[field],actual[field],{ordered:true,limit:2})}))
  return {fields:changed,property:!holds,tables,expected:digest(expected),actual:digest(actual)}
}

export function checkWorkflows(input,pin,models,options={}) {
  const {pin:actualPin,...plan}=input
  need(pin===actualPin && pin===digest(plan),'Supply the original workflow pin')
  const {legacy,reference,variants}=models
  const {allow,property,stopEarly=true,memo=false}=options
  need(Object.keys(options).every(k=>['allow','property','stopEarly','memo'].includes(k)) &&
    [allow,property].every(f=>f===undefined || typeof f==='function') && typeof stopEarly==='boolean','Check workflow options')
  need(typeof memo==='boolean' && !(memo && (allow || property)),'Memoization requires deterministic unguarded replay')
  const freshCache=()=>memo?{roots:new Map(),remaining:4194304}:null
  const oldCache=freshCache(),refCache=freshCache()
  const {checks,paths}=plan
  const fields=Object.keys(checks)
  const ids=Object.keys(variants)
  need(fields.length && paths.length && paths.length<=1024 && ids.length && ids.length<=64 &&
    ids.every(id=>/^[a-z][a-z0-9_-]{0,63}$/i.test(id)),'Supply named variants and nonempty paths')
  const required=fields.filter(k=>['change','joint'].includes(checks[k]))
  const witnessed=new Set(), skipped=[], accepted=[]
  let checkpoints=0, bytes=0
  const evidence=[]
  for(const path of paths) {
    const rows=[], before=[]
    need(['fresh','resume','rollback','rebuild'].includes(path.lane) && path.steps.length<=96 &&
      path.prefix.length<=64 && path.steps.length>0,'Invalid lane or path')
    const status=answers(reference,legacy,path,fields,allow,property,(row,i,holds)=>{
      need(holds,'Reference violates a property')
      bytes+=Buffer.byteLength(JSON.stringify(row))
      need(bytes<=16777216,'Split large observations')
      rows.push(row)
    },refCache)
    if(status==='skipped') {
      skipped.push(path.id)
      continue
    }
    answers(legacy,legacy,path,fields,null,null,(row,i)=>{
      for(const k of fields) if(!equal(row[k],rows[i][k])) {
        need(required.includes(k),'Reference changes a preserved field')
        if(path.mutation==='original' && path.lane!=='rollback')witnessed.add(k)
      }
      before.push(row)
    },oldCache)
    evidence.push(digest([before,rows]))
    accepted.push({path,rows})
    checkpoints+=rows.length
  }
  const missing=required.filter(k=>!witnessed.has(k))
  const pending=!checkpoints || missing.length>0 || skipped.length>0
  const results=[]
  for(const id of ids) {
    const cache=freshCache()
    let witness=null, checked=0
    for(const {path,rows} of accepted) {
      const app=variants[id]
      answers(app,legacy,path,fields,null,property,(row,i,holds)=>{
        checked++
        if(!holds || !equal(rows[i],row)) {
          if(!witness) {
            witness={id:path.id,lane:path.lane,mutation:path.mutation,
              prefix:path.lane==='fresh'?[]:path.prefix,steps:path.steps.slice(0,i),
              ...difference(rows[i],row,fields,holds)}
            // Reconstruct the exact failing prefix from scratch before reporting.
            let reproduced=false
            answers(app,legacy,{...path,steps:witness.steps},fields,null,property,(again,j,valid)=>{
              if(i===j) reproduced=equal(again,row) && holds===valid
              else need(valid && equal(again,rows[j]),'Earlier divergence on replay')
            })
            need(reproduced,'Unstable workflow witness')
          }
          if(stopEarly)return false
        }
      },cache)
      if(stopEarly && witness)break
    }
    results.push({id,decision:witness?'exposed':pending?'review':'survived',witness,checked})
  }
  need(digest(plan)===pin,'Plan changed during replay')
  const result={plan:pin,baseline:digest(evidence),checkpoints,missing,skipped,results}
  return {...result,pin:digest(result)}
}
