// Triage candidates in one pass, retaining access to the broad source reports.
import { readFileSync,lstatSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { syntax } from './syntax.mjs'
import { collect } from './policies.mjs'
import { need,digest } from './atlas-scan.mjs'

function basis(s) {
  if(s.layer==='route')return
  if(s.layer==='sql' || s.layer==='request')return s.layer
  if(s.reason!=='method')return s.reason
  if(/(?:Handler|Listener|Dialog|Modal|Button|Menu|Callback|Preview|State|Cache|View|Icon|FromDOM)$/.test(s.method) ||
     /^(?:event|state|document|window|element|history|style|searchParams|local|selection)$/i.test(s.receiver))return
  if(/^handle(?:Update|Restore|Delete|Transfer|Move)$/.test(s.method) && s.layer==='ui')return 'ui-action'
  if(/^(?:handle|on|use|confirm|show|open|toggle)[A-Z]/.test(s.method))return
  if(s.model || s.layer==='member' || s.receiver && s.layer==='ui')return 'member'
  if(/^[a-z]{2,12}_(?:update|delete|untrash|restore|move|transfer)_/.test(s.method))return 'named-action'
  if(/^(?:update|delete|remove|restore|move|reassign|transfer|edit|patch|destroy|purge|save)[A-Z_]/.test(s.method))
    return 'named-action'
}

function intent(c) {
  const q=c.quote
  if(c.type==='test'){
    if(/\b(?:assertSessionHasNoErrors|assertStatus|assertResponseStatusCodeSame|toHaveStatus|status_code|assertRedirect|assertOk|assertSuccessful)\b/i.test(q) ||
      /\b(?:status(?:Code)?|response\.status)\b.*\b[23]\d\d\b/i.test(q))return
    if(/\b(?:assert\w*|expect|verify|toEqual|toHave\w*|toBe\w*|raises)\b/i.test(q))return 'expectation'
    if(/(?:^|[_\s])(?:if|when|unless|only|must|can|cannot|should|without|preserves?|wipes?|clears?|removes?|rejects?|prevents?|requires?|keeps?|remains?|allows?|after|before|fails?)(?:[_\s]|$)/i.test(q))
      return 'behavior-test'
    return
  }
  if(/^(?:#+\s|[-*]?\s*\[.*\]\()/.test(q) || /(?:\b(?:package|library|dependency|dependencies|translations?|readme|version|docs?|release notes|changelog)\b|^bump\b)/i.test(q.replace(/\]\([^)]+\)/g,']')))return
  if(c.type==='history'){
    if(/\b(?:only|after|before|when|if|unless|instead|rather|during|between|other|restrict\w*|must|should|prevent\w*|allow\w*|default|enforc\w*|destination|automatically|now|don't|cannot|never|keep\w*|preserv\w*)\b/i.test(q) ||
      /عند|بعد|يجب|يمكن|لازم/.test(q))return 'change-condition'
    return
  }
  if(/\b(?:copy|click|press|select|double-click|tap)\b/i.test(q) &&
    !/\b(?:cannot|must|permanently|cannot be undone|will also|automatically)\b/i.test(q))return
  if(c.modality==='restrict' || c.modality==='permit-or-require' ||
    /\b(?:automatically|will|unless|after|before|without|when|instead|default|always|remains?|preserves?|causes?|associated|related|keeping|except|each|every|everything|including|while|also|leaves?)\b/i.test(q) ||
    /عند|بعد|قبل|تلقائي/.test(q))return 'condition'
}

export function prepareFocus(dir,modules){
  const parser=syntax(dir,modules)
  return ()=>{parser.reset();return analyze(dir,parser)}
}

export function focus(dir, modules){
  return analyze(dir,modules===undefined?null:syntax(dir,modules))
}
function analyze(dir,parser){
  const {impl,policy}=collect(dir,parser)
  const rows=[],seen=new Set(),deferred={}
  function consider(task,record,reason){
    const {file,kind,id}=record
    const line=record.line ?? record.record
    const key=JSON.stringify([task,file,line,kind])
    if(!reason || seen.has(key)){
      const why=reason?'duplicate':task
      deferred[why]=(deferred[why] || 0)+1
      return
    }
    seen.add(key)
    rows.push({task,file,line,kind,reason,id,...(record.commit?{commit:record.commit}:{})})
  }
  for(const s of impl.sites)consider('operations',s,basis(s))
  for(const c of policy.candidates)consider('policies',c,intent(c))
  return {...(parser?{ast:structuredClone(parser.stats)}:{}),revision:impl.revision,scanned:impl.scanned,skipped:impl.skipped,reached:policy.reached,
    gaps:impl.gaps,skips:policy.skips,conflicts:policy.conflicts,decision:'review',rows,deferred,
    note:'A shortlist for review. Reopen operations and policies for context and omitted leads.'}
}

const tasks=['operations','policies']
const valid=x=>x && tasks.includes(x.task) && typeof x.file==='string' && x.file.length>0 &&
  x.file.length<=1024 && Number.isSafeInteger(x.line) && x.line>0 &&
  ['transfer','restore','update','delete'].includes(x.kind)
const key=x=>JSON.stringify([x.task,x.file,x.line,x.kind])
const ratio=(n,d)=>d?n/d:null

// Every scanned file in the named evaluation scope must be fully annotated.
// Empty denominators are undefined. A wrong classification is both a miss and an extra.
export function score(report,oracle) {
  need(/^[\da-f]{64}$/.test(report?.revision) && oracle?.revision===report.revision &&
    oracle.exhaustive===true && Array.isArray(oracle.files) && oracle.files.length>0 &&
    oracle.files.length<=30000 && oracle.files.every(x=>typeof x==='string' && x.length>0 && x.length<=1024),
    'Supply an exhaustive oracle for the exact source revision')
  const files=new Set(oracle.files)
  need(files.size===oracle.files.length,'Repeated scope')
  for(const list of [oracle.rows,report.rows])need(Array.isArray(list) && list.length<=20000 &&
    list.every(valid),'Invalid label or prediction')
  need(oracle.rows.every(x=>files.has(x.file)) && new Set(oracle.rows.map(key)).size===oracle.rows.length,
    'Labels must be unique and in scope')
  const eligible=report.rows.filter(x=>files.has(x.file))
  function compute(task){
    const selected=x=>!task || x.task===task
    const actual=new Set(eligible.filter(selected).map(key))
    const expected=new Set(oracle.rows.filter(selected).map(key))
    const extra=[...actual].filter(k=>!expected.has(k))
    const missing=[...expected].filter(k=>!actual.has(k))
    const fp=extra.length,fn=missing.length,tp=actual.size-fp
    return {tp,fp,fn,precision:ratio(tp,tp+fp),recall:ratio(tp,tp+fn),f1:ratio(2*tp,2*tp+fp+fn),
      extra:extra.slice(0,100).map(x=>JSON.parse(x)),missing:missing.slice(0,100).map(x=>JSON.parse(x))}
  }
  return {revision:report.revision,oracle:digest(JSON.stringify(oracle)),scope:files.size,
    outOfScope:report.rows.length-eligible.length,overall:compute(),...Object.fromEntries(tasks.map(t=>[t,compute(t)]))}
}
function read(file){
  const info=lstatSync(file)
  need(info.isFile() && info.size<=16777216,'Split large inputs')
  return JSON.parse(readFileSync(file,'utf8'))
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    const args=process.argv.slice(2)
    need(args.length===1 || args.length===2 && args[1]==='--ast' || args.length===3 && (args[0]==='score' || args[1]==='--parsers'),'Invalid arguments')
    console.log(JSON.stringify(args.length===3 && args[0]==='score'?score(read(args[1]),read(args[2])):focus(args[0],args.length===2?join(homedir(),'.codex','proofclimb-tools','syntax-v1','node_modules'):args[2])))
  }catch{
    console.log(JSON.stringify({decision:'review',error:'Check focus ROOT [--ast | --parsers ABS_NODE_MODULES] or focus score REPORT.json ORACLE.json, revision and exhaustive scope.'}))
    process.exitCode=2
  }
}
