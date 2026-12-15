// Read-only source candidates. Never require the target or evaluate expressions.
import { lstatSync, realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { scanAtlas, digest, need } from './atlas-scan.mjs'
import { lex, split } from './bridge.mjs'
import { tests, docs } from './research.mjs'

export const limits = {maxEntries:120000,maxFiles:30000,maxDepth:48,maxFileBytes:1048576,maxBytes:67108864}
const hidden = /password|secret|token|credential|bearer|api_?key|private_?key/i
const safe = v => typeof v==='string' && /^[A-Za-z_$][\w$]{0,95}$/.test(v) && !hidden.test(v)
const member = v => ['->','::','.','?.'].includes(v)
const literal = a => a?.length===1 ? a[0].s : undefined
const names = x => [...new Set(x.filter(safe))]
function entries(node,php) {
  if(node?.v!==(php?'[':'{'))return []
  return split(node.children).flatMap(a=>{
    const key=a[0].s ?? a[0].v
    return safe(key) && (a[1]?.v===(php?'=>':':') || (!php && a.length===1)) ? [[key,a.slice(2)]] : []
  })
}

const prefix = /^(?:handle|on|do|use|run|perform|confirm|submit|execute)(?=[A-Z_])/
function action(raw) {
  if(/^use[A-Z].*(?:Mutation|Query|Hook)$/.test(raw))return
  if(raw==='del' || raw==='detach')return 'delete'
  const name=raw.replace(/^[a-z]{2,12}_(?=(?:update|delete|untrash|restore|move|transfer)_)/,'').replace(prefix,'').replace(/^_/,'').replace(/^[A-Z]/,c=>c.toLowerCase())
  if(/^(?:restore|undelete|untrash|recover|unarchive|reinstate)(?:$|[A-Z_])/.test(name) ||
    /^(?:restore|undelete|untrash|recover|unarchive|reinstate)$/i.test(name))return 'restore'
  if(/^sync[A-Z]\w*To(?:Another|New|Target|Destination)[A-Z]/.test(name))return 'transfer'
  if(/^(?:move|transfer|reassign|relocate|redistribute|changeOwner|assignOwner|switchOwner)(?:$|[A-Z_])/.test(name))return 'transfer'
  if(/^(?:delete|remove|destroy|erase|trash|purge|forceDelete|forceDestroy|softDelete|findOneAndDelete|findByIdAndDelete|findOneAndRemove|findByIdAndRemove)(?:$|[A-Z_])/.test(name))return 'delete'
  if(/^(?:update|edit|patch|put|modify|replace|upsert|findOneAndUpdate|findByIdAndUpdate|findOneAndReplace|increment|decrement|updateOrCreate)(?:$|[A-Z_])/.test(name))return 'update'
}
const transferField=/^(?:(?:new|to|from|destination|source|target)_?(?:owner|assignee|location|warehouse|team|account|user|project|group|board|branch|department|folder)|owner|assignee|assigned_?to|supervisor|warehouse|location|forum|current_?team)_?(?:id)?$/i
function infer(kind, pairs) {
  const fields=names(pairs.map(([k])=>k))
  const lower=new Set(fields.map(x=>x.toLowerCase()))
  let reason='method'
  if(kind==='update'){
    const deletion=pairs.find(([k])=>/^(?:deleted_?at|is_?deleted|deleted)$/i.test(k))
    if(deletion){
      const v=deletion[1].length===1?deletion[1][0].v.toLowerCase():''
      if(['null','false','0'].includes(v)){ kind='restore';reason='clear-marker' }
      if(['true','1'].includes(v) || /^(?:now|current_timestamp|new)$/i.test(deletion[1][0]?.v)){
        kind='delete';reason='set-marker'
      }
    }else if(pairs.some(([k,v])=>transferField.test(k) && v[0]?.v.toLowerCase()==='null') &&
      pairs.every(([k,v])=>!transferField.test(k) || v[0]?.v.toLowerCase()==='null')){
      reason='clear-assignment'
    }else if(fields.some(k=>/^old_?\w+/i.test(k) && lower.has(k.replace(/^old_?/i,'').toLowerCase()) &&
      /(?:id|owner|assignee|location|team|category|warehouse)$/i.test(k)) ||
      fields.some(k=>transferField.test(k)) ||
      (fields.some(k=>/^(?:swimlane|column|lane|board|folder|parent|group|stage|container)_?id$/i.test(k)) &&
       fields.some(k=>/^(?:position|rank|sequence|sort_?order|moved_?at)$/i.test(k)))){ kind='transfer';reason='assignment' }
  }
  return {kind,fields:fields.slice(0,32),reason,...(fields.length>32?{clipped:true}:{})}
}
// Preserve only SQL structure across literal concatenation. An unresolved
// prefix is a placeholder, never a table name to be queried.
function sqlInput(a,php) {
  const joiner=php?'.':'+'
  if(!a?.[0]?.s || a[1]?.v!==joiner || !/^\s*(?:update|delete\s+from)\s/i.test(a[0].s))return
  const parts=split(a,joiner)
  if(parts.length>256)return
  return parts.map(part=>literal(part) ?? '?').join('').replace(
    /^(\s*(?:update|delete\s+from)\s+["\x60]?)\?(\w+)/i,'$1dynamic_$2').replace(/^(\s*(?:update|delete\s+from)\s+["\x60])\?(?=["\x60])/i,'$1dynamic_table').replace(/^(\s*(?:update|delete\s+from)\s+)\?(?=\s|$)/i,'$1dynamic_table')
}
function sqlChange(text) {
  if(typeof text!=='string')return
  const m=/^\s*(update|delete\s+from)\s+["\x60\[]?([A-Za-z_]\w*)["\x60\]]?\s*(?:set\s+([\s\S]+?)\s*(?:\bwhere\b|;|$)|where\b|;|$)/i.exec(text)
  if(!m || !safe(m[2]))return
  const update=/update/i.test(m[1])
  if(update && !m[3])return
  const pairs=[...(m[3]||'').matchAll(/(?:^|,)\s*["\x60]?(\w+)["\x60]?\s*=\s*([a-z0-9_]*)(?=\b|[?:])/ig)]
    .map(x=>[x[1],[{v:x[2]}]])
  return {...infer(update?'update':'delete',pairs),receiver:m[2],layer:'sql'}
}
function route(raw){
  if(typeof raw!=='string' || raw.length>240 || !raw.startsWith('/') || hidden.test(raw))return
  const path=raw.replace(/\$\{[^{}\/]{1,80}\}|:[\w]+|\{[\w]+\}/g,'{}').replace(/\/$/,'') || '/'
  return /^\/(?:[\w.-]+|\{\})(?:\/(?:[\w.-]+|\{\}))*$/.test(path)?path:undefined
}
function verbKind(verb,path){
  const last=path?.split('/').at(-1)
  const named=last && action(last)
  return named || ({PUT:'update',PATCH:'update',DELETE:'delete'})[verb]
}
function endpoint(method,args,php,receiver) {
  const options=entries(args[method==='fetch'?1:0]?.[0],php)
  const option=k=>literal(options.find(([key])=>key===k)?.[1])
  const path=route(literal(args[0]) ?? option('url'))
  const verb=(/^(?:fetch|axios|request)$/i.test(method)?option('method'):method)?.toUpperCase()
  if(!['POST','PUT','PATCH','DELETE'].includes(verb))return
  if(!path && !/^(?:axios|http|api|client|Route|router|app|request|fetch)$/i.test(receiver || method))return
  return {verb,path}
}

export function extractOperations(file,source,emit,gap) {
  const php=/\.php$/i.test(file)
  if(php && !/^\s*<\?php\b/i.test(source))return gap('php-template')
  let nodes
  try {nodes=lex(source,php,true)} catch {return gap('syntax-or-limit')}
  const stack=php?(/\b(?:Illuminate\\|DB::|Route::|extends\s+(?:Model|Controller)\b|Eloquent\b)/.test(source) ||
    /(?:^|\/)(?:app\/(?:Models|Http|Services)|routes)\//.test(file)?'laravel':'php'):
    (/\.[jt]sx$/i.test(file) || /\b(?:from\s*['"]react['"]|React\.)/.test(source)?'react':'node')
  let remaining=400000,stopped=false
  function walk(list,scope,writes=new Map()) {
    const inner=new Map(), values=new Map(),sqlVars=new Map()
    let statement=0
    for(let i=0;i<list.length;i++){
      if(stopped)return
      const node=list[i], name=node.v, prev=list[i-1]?.v, next=list[i+1], call=next?.v==='('
      if(name===';')statement=i+1
      if(node.children){
        // Track possible writes through conditional blocks and calls inside
        // conditions. Do not carry receiver state between function bodies.
        const branch=(name==='(' && ['if','while','elseif'].includes(prev)) ||
          (name==='{' && (prev==='else' || prev==='(' && ['if','elseif','while'].includes(list[i-2]?.v)))
        walk(node.children,inner.get(node) ?? scope,branch && !inner.has(node)?writes:undefined)
        continue
      }
      if(!safe(name))continue
      if(next?.v==='='){
        const rhs=list[i+2]
        if(member(prev)){
          const key=list[i-2]?.v
          if(safe(key)){
            if(!writes.has(key))writes.set(key,new Map())
            writes.get(key).set(name,[rhs || {v:''}])
          }
        }else{
          values.set(name,rhs)
          sqlVars.delete(name)
          if(rhs?.sql || /^\s*(?:update|delete\s+from)\s/i.test(rhs?.s || '')){
            const expr=list.slice(i+2,i+258)
            const end=expr.findIndex(n=>n.v===';')
            const sql=rhs.sql ?? sqlInput(end<0?expr:expr.slice(0,end),php) ?? rhs.s
            sqlVars.set(name,sql)
          }
        }
      }
      if(next?.v==='=' && !member(prev)){
        const arrow=list.slice(i+2,i+10).findIndex(n=>n.v==='=>')
        if(arrow>=0 && list[i+3+arrow]?.v==='{')inner.set(list[i+3+arrow],{...scope,handler:name})
      }
      if(!call)continue
      const receiver=member(prev) && safe(list[i-2]?.v)?list[i-2].v:undefined
      const args=split(next.children)
      const body=list[i+2]?.v===':' ? list.slice(i+3,i+12).find(x=>x.v==='{' || x.v===';') : list[i+2]
      if(prev==='function' || body?.v==='{' && !member(prev) && !['if','while','for','switch','catch'].includes(name)){
        if(body?.v==='{')inner.set(body,{...scope,handler:name})
        continue
      }
      if(['if','for','while','catch','function','switch','array','isset','new'].includes(name))continue
      const here={file,line:node.line,stack,...scope,method:name,...(receiver?{receiver}:{})}
      const val=a=>a?.length===1 ? values.get(a[0].v) ?? a[0] : undefined
      if(/^(?:exec|execute|query|sql_query|prepare|run|statement|mysqli_query|pg_query|raw|update|delete)$/i.test(name)){
        const stmt=args[/^(?:mysqli_query|pg_query)$/.test(name) && args.length>1?1:0]
        const sql=sqlChange((stmt?.length===1?sqlVars.get(stmt[0].v):undefined) ?? val(stmt)?.sql ?? val(stmt)?.s ?? sqlInput(stmt,php))
        if(sql){emit({...here,...sql});continue}
      }
      const wire=endpoint(name,args,php,receiver)
      if(wire && /^(?:Route|router|app|server)$/i.test(receiver) && stack!=='react'){
        const handler=args.at(-1)
        const controller=handler?.length===1 && handler[0].v==='['?literal(split(handler[0].children)[1]):undefined
        const target=controller ?? (handler?.length===1 ? handler[0].v : undefined)
        if(wire.path){
          const link={...wire,...(safe(target)?{handler:target}:{})}
          inner.set(next,link)
          emit({...here,...link,kind:verbKind(wire.verb,wire.path) || 'unknown',layer:'route',fields:[],reason:'registration'})
        }else gap('dynamic-route')
        continue
      }
      const net=wire && (!php || /^(?:Http|client|http)$/i.test(receiver)) &&
        (wire.path || /^(?:fetch|axios|request)$/i.test(name) || /^(?:axios|http|api|client|router)$/i.test(receiver))
      const table=list.slice(Math.max(statement,i-24),i).findIndex(x=>x.v==='table')
      const target=table>=0 && list[Math.max(statement,i-24)+table+1]
      const model=target && (literal(target.children) ??
        (target.children?.[1]?.v==='::' && target.children[2]?.v==='TABLE'?target.children[0].v:undefined))
      let kind=net?verbKind(wire.verb,wire.path):action(name)
      if(!php && name==='assign' && receiver==='Object' && args.length>=2 &&
         args[0].length===1 && safe(args[0][0].v)){
        const key=args[0][0].v
        if(!writes.has(key))writes.set(key,new Map())
        for(const [field,value] of entries(val(args[1]),false))writes.get(key).set(field,value)
      }
      const save=/^save(?:OrFail|Quietly)?$/.test(name)
      const chain=save && member(prev) && list[i-2]?.v==='(' && /^(?:forceFill|fill)$/.test(list[i-3]?.v)
      if(!kind && save && (writes.has(receiver) || chain))kind='update'
      if(!kind && save && scope.handler && action(scope.handler)==='update' &&
        (receiver || member(prev)) && args.length>=2 && args.slice(1).some(a=>safe(a[0]?.v)))kind='update'
      const setter=/^set(?:[A-Z]\w*)?(?:Fields|Attributes|Properties|Values)$/.test(name)
      if(setter)kind='update'
      if(name==='replace' && args[0]?.[0]?.v!=='{')continue
      if(!kind || /^(?:Array|Set|Map|cache|map|set|localStorage|sessionStorage|console|classList|headers|params)$/i.test(receiver))continue
      // A payload may be referenced thousands of times in a single source.
      for(const arg of args)remaining-=val(arg)?.children?.length || arg.length
      if(remaining<0){stopped=true;gap('work-limit');return}
      const dataArgs=/^(?:find\w+And\w+|updateOne|updateMany)$/.test(name) && args.length>=2?args.slice(1,2):args
      const shape=dataArgs.flatMap(a=>{
        if(php && a.at(-2)?.v==='validate' && a.at(-1)?.v==='(')
          return entries(a.at(-1).children[0],true)
        if(php && a.length===2 && a[0].v==='array' && a[1].v==='(')
          return entries({...a[1],v:'['},true)
        return entries(val(a),php)
      })
      const nested=shape.find(([key])=>key==='data' || key==='$set')?.[1]
      if(nested)remaining-=val(nested)?.children?.length || 0
      if(remaining<0){stopped=true;gap('work-limit');return}
      const pairs=nested?entries(val(nested),php):shape
      if(chain)pairs.push(...entries(list[i-2].children[0],php))
      if(writes.has(receiver) && /^(?:save|update)/.test(name)){
        pairs.push(...writes.get(receiver))
        writes.delete(receiver)
      }
      const inferred=infer(kind,pairs)
      if(inferred.kind==='update' && !pairs.length && model && scope.handler &&
        action(scope.handler)==='transfer' && args.length===1 && safe(args[0]?.[0]?.v)){
        inferred.kind='transfer'
        inferred.reason='transfer-context'
      }
      if(inferred.kind==='update' && scope.handler && action(scope.handler)==='restore' &&
        inferred.fields.some(f=>/(?:^|_)(?:state|status|archived|deleted)$/i.test(f))){
        inferred.kind='restore'
        inferred.reason='restore-context'
      }
      const layer=net?'request':stack==='react'?'ui':(receiver||member(prev))?'member':'call'
      emit({...here,...inferred,layer,...(net?wire:{}),...(safe(model)?{model}:{})})
    }
  }
  walk(nodes,{})
}

const checks={
  update:['reload changed fields','preserve untouched fields','repeat the same change'],
  delete:['check visibility and storage separately','follow dependent rows','repeat removal on a disposable copy'],
  transfer:['compare old and new readers','check historical attribution','conserve counts and amounts'],
  restore:['check restored visibility','recheck dependent rows','prevent duplicate notifications']
}
export function operations(dir, visit, parser) {
  need(typeof dir==='string' && dir && lstatSync(dir).isDirectory(),'operations ROOT')
  const sites=[],gaps=[],caps=new Set(),stacks={},seen=new Map()
  const scan=scanAtlas(realpathSync.native(dir),limits,({file,hash},source)=>{
    visit?.(file,source)
    if(sites.length>=4000){caps.add('sites');return}
    if(tests.test(file) || docs.test(file) || !/\.(?:php|[cm]?[jt]sx?)$/i.test(file) || /\.blade\.php$/i.test(file))return
    function emit(item){
      if(sites.length>=4000){caps.add('sites');return}
      const key=JSON.stringify([file,hash,item])
      const index=seen.get(key) || 0
      seen.set(key,index+1)
      sites.push({...item,id:digest(key+'#'+index)})
      stacks[item.stack]=(stacks[item.stack]||0)+1
    }
    const gap=reason=>{
      if(gaps.length<128)gaps.push({file,reason})
      else caps.add('gaps')
    }
    if(!parser)return extractOperations(file,source,emit,gap)
    const prior=parser.lookup(file,hash)
    if(prior){for(const row of prior)emit(row);return}
    const local=[]
    let partial=false
    extractOperations(file,source,item=>{if(local.length<4000)local.push(item);else{partial=true;caps.add('sites')}},reason=>{partial=true;gap(reason)})
    for(const site of parser.analyze(file,source,local,gap,partial?null:hash))emit(site)
  })
  const routes=new Map()
  for(const site of sites.filter(s=>s.layer==='route')){
    const key=site.verb+' '+site.path
    if(!routes.has(key))routes.set(key,[])
    routes.get(key).push(site.id)
  }
  const links=sites.filter(s=>s.layer==='request').map(({id,verb,path})=>{
    const targets=routes.get(verb+' '+path) || []
    return {id,state:targets.length===1?'candidate':targets.length?'ambiguous':'unresolved',count:targets.length,targets:targets.slice(0,8)}
  })
  const plan=Object.entries(checks).flatMap(([kind,checks])=>{
    const ids=sites.filter(s=>s.kind===kind && s.layer!=='route').map(s=>s.id)
    return ids.length?[{kind,ids,checks}]:[]
  })
  return {...scan,reached:[...scan.reached,...caps],stacks,sites,links,plan,gaps,
    status:'candidates',limits:['Heuristic calls only. Check registration, dynamic paths, instance types, data and event delivery in an isolated run.']}
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  try {need(process.argv.length===3,'operations ROOT');console.log(JSON.stringify(operations(process.argv[2])))}
  catch {console.log(JSON.stringify({decision:'review',error:'Supply operations ROOT for a readable project directory.'}));process.exitCode=2}
}
