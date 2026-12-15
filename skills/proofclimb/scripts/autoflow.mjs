// Read only. No application module, package script or project tool is executed.
import { lstatSync, realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { lex } from './bridge.mjs'
import { scanAtlas, need } from './atlas-scan.mjs'

const limits={maxDepth:24,maxFiles:24000,maxBytes:96*1024*1024,maxFileBytes:768*1024,maxEntries:70000}
const valid=x=>typeof x==='string' && /^[a-zA-Z][\w-]{0,79}$/.test(x) &&
  !/secret|auth|password|credential|session|token|private|cookie|login|payment/i.test(x)
const normalize=x=>x.replace(/([a-z0-9])([A-Z])/g,'$1_$2').replaceAll('-','_').toLowerCase()
const action=x=>['store','create','add','new'].includes(x)?'create':['edit','update','patch'].includes(x)?'update':null
const tableOf=path=>{
  for(const item of path.split('/').reverse()){
    if(valid(item) && !action(item) && !['api','admin','v1','v2'].includes(item))return item
  }
}

function routes(nodes, prefix, emit, depth=0){
  if(depth>64)throw Error()
  for(let i=0;i<nodes.length;i++){
    const node=nodes[i]
    if(node.v==='Route' && nodes[i+1]?.v==='::' && nodes[i+3]?.v==='('){
      const verb=nodes[i+2]?.v, args=nodes[i+3].children
      const path=args[0]?.s
      if(verb==='prefix'){
        const block=nodes[i+6]?.v==='('?nodes[i+6].children.find(t=>t.v==='{'):null
        if(!block || nodes[i+4]?.v!=='->' || nodes[i+5]?.v!=='group' ||
           typeof path!=='string' || !/^[\w/-]{1,120}$/.test(path))throw Error()
        routes(block.children,prefix+path+'/',emit,depth+1)
        i+=6
        continue
      }
      if(verb==='group'){
        const pairs=args[0]?.children || []
        const key=pairs.findIndex(n=>n.s==='prefix')
        const next=key<0?'':pairs[key+2]?.s
        const block=args.find(t=>t.v==='{')
        if(typeof next!=='string' || !block)throw Error()
        routes(block.children,prefix+next+'/',emit,depth+1)
        i+=3
        continue
      }
      if(typeof path!=='string' || !/^[\w/{}?-]{1,180}$/.test(path))continue
      const full='/'+(prefix+path).replace(/\/+/g,'/').replace(/^\/|\/$/g,'')
      const name=tableOf(full)
      if(!name || !/^\/[\w/{}?-]{1,240}$/.test(full))continue
      if(verb==='resource'||verb==='apiResource'){
        if(nodes[i+4]?.v==='->' || args.filter(a=>a.v===',').length>1)throw Error()
        emit(name,'create','write',node.line,{path:full,method:'POST'})
        emit(name,'update','write',node.line,{path:full+'/{id}',method:'PUT/PATCH'})
      }else if(['post','put','patch','get'].includes(verb)){
        const what=full.split('/').map(action).filter(Boolean).pop() ||
          (verb==='put'||verb==='patch'?'update':verb==='post' && full.endsWith('/'+name)?'create':null)
        if(what)emit(name,what,verb==='get'?'entry':'write',node.line,{path:full,method:verb.toUpperCase()})
      }
    }
    if(node.children)routes(node.children,prefix,emit,depth+1)
  }
}

function clients(nodes, emit, depth=0){
  if(depth>64)throw Error()
  for(let i=0;i<nodes.length;i++){
    const n=nodes[i]
    if(n.v==='('){
      const method=nodes[i-1]?.v || ''
      const member=['.','?.'].includes(nodes[i-2]?.v)
      const target=nodes[i-3]?.v || ''
      const hit=/^(create|update|patch|add)([A-Z][a-zA-Z0-9]{1,62})$/.exec(method)
      if(hit && member && /(?:api|client|service|repository|store)$/i.test(target) && valid(target)){
        emit(hit[2],action(hit[1]),'client',n.line,{method})
      }else if(member && ['post','put','patch'].includes(method)){
        const path=n.children[0]?.s
        if(path && /^\/[\w/-]{1,200}$/.test(path)){
          const name=tableOf(path)
          if(name)emit(name,method==='post'?'create':'update','client',n.line,{method:method.toUpperCase(),path})
        }
      }
    }
    if(n.children)clients(n.children,emit,depth+1)
  }
}

export function autoflow(root){
  need(root && lstatSync(root).isDirectory(),'autoflow ROOT')
  const groups=new Map(), stack=new Set(), gaps=[], omitted=new Set()
  let count=0
  const schemas=[]
  const scan=scanAtlas(realpathSync.native(root),limits,({file,hash},source)=>{
    if(/(?:^|\/)storage\/framework\//i.test(file))return
    if(/(^|\/)(?:tests?|fixtures?|spec|__tests__|examples?|stories|mocks?)\/|\.(?:test|spec|stories)\./i.test(file))return
    function emit(name,kind,role,line,detail={}){
      if(!valid(name) || !kind || !line)return
      if(count>=4000){omitted.add('evidence');return}
      const resource=normalize(name)
      const key=resource+':'+kind
      if(!groups.has(key))groups.set(key,{resource,action:kind,evidence:[]})
      const links=groups.get(key).evidence
      if(links.length>=24){omitted.add('per-workflow');return}
      links.push({file,hash,line,role,...detail})
      count++
    }
    try{
      if(/(?:^|\/)(?:composer|package)\.json$/.test(file)){
        const manifest=JSON.parse(source)
        const deps={...manifest.require,...manifest.dependencies,...manifest.devDependencies}
        for(const [name,label] of [['laravel/framework','Laravel'],['react','React'],['vue','Vue'],['express','Express']])
          if(Object.hasOwn(deps,name))stack.add(label)
      }else if(file.endsWith('.blade.php')){
        const stripped=source.replace(/\{\{--[\s\S]*?--\}\}|<!--[\s\S]*?-->/g,t=>t.replace(/[^\n]/g,' '))
        for(const hit of stripped.matchAll(/<form\b[^>]{0,2048}?\baction\s*=\s*["']\s*\{\{\s*route\(\s*['"](?:[\w-]+\.)*([\w-]+)\.(store|update)['"]/gi))
          emit(hit[1],action(hit[2]),'form',stripped.slice(0,hit.index).split('\n').length)
      }else if(file.endsWith('.php') && source.includes('Route::')){
        routes(lex(source,true),'',emit)
      }else if(/\.[cm]?[jt]sx?$/.test(file) && /\.(?:add|create|update|patch|post|put)/.test(source)){
        clients(lex(source,false),emit)
      }else if(file.endsWith('.sql')){
        for(const hit of source.matchAll(/^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["[]?(\w+)\b/gim)){
          if(schemas.length<4096 && valid(hit[1]))
            schemas.push({name:normalize(hit[1]),file,hash,line:source.slice(0,hit.index).split('\n').length})
          else if(schemas.length>=4096){omitted.add('schema');break}
        }
      }
    }catch{
      if(gaps.length<64)gaps.push({file,reason:'parse'})
      else omitted.add('gaps')
    }
  })
  for(const {name,file,hash,line} of schemas)for(const op of ['create','update']){
    const group=groups.get(name+':'+op)
    if(!group)continue
    if(group.evidence.length>=24 || count>=4000){omitted.add('schema');continue}
    group.evidence.push({file,hash,line,role:'schema'})
    count++
  }
  const flows=[...groups.values()].map(x=>{
    const kinds=new Set(x.evidence.map(e=>e.role))
    return {...x,layers:kinds.size}
  }).sort((a,b)=>b.layers-a.layers || a.resource.localeCompare(b.resource,'en') || a.action.localeCompare(b.action))
  if(flows.length>256)omitted.add('workflows')
  return {...scan,decision:'review',stack:[...stack].sort(),flows:flows.slice(0,256),gaps,
    reached:[...scan.reached,...omitted],note:'Candidate source links. Confirm the rendered form and durable outcome in a disposable instance.'}
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    need(process.argv.length===3,'autoflow ROOT')
    console.log(JSON.stringify(autoflow(process.argv[2])))
  }catch{console.log(JSON.stringify({decision:'review',error:'Use autoflow ROOT with a readable directory'}));process.exitCode=2}
}
