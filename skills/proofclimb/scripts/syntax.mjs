// Trusted optional parsers live outside the analyzed checkout. Never load project code.
import { createRequire } from 'node:module'
import { isAbsolute, relative, sep, join } from 'node:path'
import { realpathSync, lstatSync } from 'node:fs'
import { need } from './atlas-scan.mjs'

const id=x=>typeof x==='string' && /^[a-zA-Z_$][\w$]{0,95}$/.test(x) &&
  !/secret|password|token|credential|bearer|private_?key|api_?key/i.test(x)
const boundary=(base,file)=>{
  const diff=relative(base,file)
  return isAbsolute(diff) || diff.startsWith('..'+sep) || diff==='..'
}
const destination=/^(?:new|target|destination|next|to)(?:[A-Z_]|$)/
const targetKey=/^(?:owner|assignee|team|project|user|location|folder|collection|node|allocation|warehouse|destination|account|board|group|branch|department)_?id$/i
const command=name=>{
  if(!id(name))return
  const short=name.replace(/^use([A-Z])/,(_,v)=>v.toLowerCase())
  if(/^(?:edit|update|patch|replace|rename|modify|touch|touchIfTouching)(?:$|[A-Z_])/.test(short))return 'update'
  if(/^(?:delete|destroy|detach|remove|purge|softDelete|forceDelete)(?:$|[A-Z_])/.test(short))return 'delete'
  if(/^(?:restore|untrash|recover|undelete)(?:$|[A-Z_])/.test(short))return 'restore'
  if(/^(?:transfer|move|reassign|relocate)(?:$|[A-Z_])/.test(short))return 'transfer'
}

function hookKind(name){
  if(!id(name) || !/^use[A-Z]/.test(name) || /(?:Query|Queries)$/.test(name))return
  return command(name.replace(/^useRequest(?=[A-Z])/,'use'))
}

function phpCalls(engine,source,add){
  const tree=engine.parseCode(source)
  if(tree.errors?.length)throw Error()
  let budget=125000
  const helpers=new WeakMap()
  function visit(node,scope,depth,owner,body){
    if(!node || typeof node!=='object')return
    if(--budget<0 || depth>160)throw Error()
    if(['class','trait','method','function'].includes(node.kind) && id(node.name?.name))
      scope=[...scope,node.name.name]
    if(node.kind==='class' || node.kind==='trait'){
      owner=node
      helpers.set(node,new Map())
    }
    if(node.kind==='method' && owner){
      const param=node.arguments[0]?.name?.name
      body={param,assigns:false,effect:false,stores:new Set(),persists:false}
      helpers.get(owner).set(node.name.name,body)
    }
    if(body && node.kind==='assign' && node.left?.kind==='propertylookup' &&
      node.left.what?.kind==='variable' && node.left.what.name===body.param)body.assigns=true
    if(node.kind==='call'){
      const callee=node.what
      const key=callee.offset ?? callee
      const method=key.kind==='string'?key.value:['identifier','name'].includes(key.kind)?key.name:null
      if(body && (!id(method) || !/^(?:query|find|get|first|is_null|isset|intval|strval)$/.test(method)))body.effect=true
      if(id(method)){
        const getter=callee.what
        const factory=body && getter?.kind==='call' && !getter.arguments.length &&
          getter.what?.kind==='name' && id(getter.what.name)?getter.what.name:null
        if(factory && ['set','put','forget','remove'].includes(method))body.stores.add(factory)
        const flush=factory && method==='save' && body.stores.has(factory)
        if(flush)body.persists=true
        const fields=[]
        for(const arg of node.arguments){
          if(arg?.kind!=='array')continue
          for(const item of arg.items){
            if(item?.key?.kind!=='string' || !id(item.key.value))continue
            fields.push({name:item.key.value,value:item.value?.offset?.name ?? item.value?.name})
          }
        }
        add({method,line:key.loc.start.line,fields,scope,member:!!callee.offset,
          flush,helpers:helpers.get(owner),argument:node.arguments[0]?.kind==='variable'?node.arguments[0].name:null,
          receiver:callee.what?.name ?? callee.what?.offset?.name,conditional:method==='touchIfTouching'})
      }
    }
    for(const [k,v] of Object.entries(node)){
      if(['loc','leadingComments','trailingComments','comments','errors'].includes(k))continue
      if(Array.isArray(v)){for(const next of v)visit(next,scope,depth+1,owner,body)}
      else if(v?.kind)visit(v,scope,depth+1,owner,body)
    }
  }
  visit(tree,[],0)
}

function scriptCalls(ts,file,source,add){
  const kind=/\.tsx$/i.test(file)?ts.ScriptKind.TSX:/\.[cm]?ts$/i.test(file)?ts.ScriptKind.TS:ts.ScriptKind.JSX
  const tree=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,false,kind)
  if(tree.parseDiagnostics.length)throw Error()
  const literal=n=>n && (ts.isIdentifier(n)||ts.isStringLiteralLike(n))?n.text:undefined
  const key=n=>ts.isPropertyAccessExpression(n)?n.name:ts.isElementAccessExpression(n)?n.argumentExpression:n
  const line=n=>tree.getLineAndCharacterOfPosition(n.getStart(tree)).line+1
  const mutations=new WeakMap()
  const resolve=(scope,n)=>{
    for(let s=scope;s;s=s.parent)if(s.names.has(n))return s.names.get(n)
  }
  function objectFields(value,scope,limit=0){
    if(!value || limit>3)return []
    if(ts.isIdentifier(value)){
      for(let s=scope;s;s=s.parent){
        if(s.payloads.has(value.text))return s.payloads.get(value.text)
        if(s.names.has(value.text))break
      }
      return []
    }
    if(ts.isCallExpression(value) && ts.isPropertyAccessExpression(value.expression) &&
      literal(value.expression.expression)==='JSON' && literal(value.expression.name)==='stringify')
      return objectFields(value.arguments[0],scope,limit+1)
    if(!ts.isObjectLiteralExpression(value))return []
    const result=[]
    for(const prop of value.properties){
      const name=literal(prop.name)
      if(!id(name))continue
      const init=prop.initializer
      const stamp=init && ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression) &&
        init.expression.name.text==='toISOString' && ts.isNewExpression(init.expression.expression) &&
        literal(init.expression.expression.expression)==='Date'
      result.push({name,stamp,value:init?literal(key(init)):name,cleared:init?.kind===ts.SyntaxKind.NullKeyword})
      if(name==='body' || name==='data')result.push(...objectFields(init,scope,limit+1))
      if(result.length>256)return []
    }
    return result
  }
  let budget=125000
  function visit(node,scope,depth){
    if(--budget<0 || depth>160)throw Error()
    if(ts.isFunctionLike(node) || ts.isBlock(node)){
      scope={parent:scope,names:new Map(),payloads:new Map(),path:scope.path}
      if(ts.isFunctionLike(node)){
        for(const p of node.parameters)scope.names.set(literal(p.name),null)
        if(id(literal(node.name)))scope.path=[...scope.path,literal(node.name)]
      }
    }
    if(ts.isImportSpecifier(node) && node.propertyName){
      scope.names.set(literal(node.name),command(literal(node.propertyName)))
    }
    if(ts.isVariableDeclaration(node)){
      const init=node.initializer
      if(id(literal(node.name)) && init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init) ||
        ts.isCallExpression(init) && /^(?:useCallback|observer|memo)$/.test(literal(key(init.expression)))))
        scope={...scope,path:[...scope.path,literal(node.name)]}
      const hook=init && ts.isCallExpression(init)?literal(key(init.expression)):null
      const mutation=hookKind(hook)
      if(ts.isObjectBindingPattern(node.name) || ts.isArrayBindingPattern(node.name)){
        for(const [idx,field] of node.name.elements.entries()){
          const name=literal(field.name)
          if(!id(name))continue
          const prop=literal(field.propertyName) ?? name
          const isAction=ts.isArrayBindingPattern(node.name)?idx===0:/^(?:mutate(?:Async)?|execute|run|submit|trigger|handle[A-Z]\w*)$/.test(prop)
          const submit=isAction && (/(?:Mutation|Action|Controller)$/.test(hook) ||
            ts.isObjectBindingPattern(node.name) && /^(?:mutate|mutateAsync|trigger)$/.test(prop))
          scope.names.set(name,mutation && submit?mutation:field.propertyName?command(prop):null)
        }
      }else if(id(literal(node.name))){
        if(init && ts.isObjectLiteralExpression(init))
          scope.payloads.set(literal(node.name),objectFields(init,scope))
        const rhs=init && literal(key(init))
        const name=literal(node.name)
        scope.names.set(name,id(rhs)?command(rhs):null)
        if(mutation){
          mutations.set(scope.names,mutations.get(scope.names) || new Map())
          mutations.get(scope.names).set(name,mutation)
        }
      }
    }
    if(ts.isBinaryExpression(node) && node.operatorToken.kind===ts.SyntaxKind.EqualsToken){
      const lhs=node.left
      const base=ts.isPropertyAccessExpression(lhs)?literal(lhs.expression):literal(lhs)
      if(base && (!ts.isPropertyAccessExpression(lhs) || /^(?:deletedAt|deleted_at|body|data)$/.test(lhs.name.text))){
        for(let s=scope;s;s=s.parent){
          if(s.names.has(base)){s.payloads.delete(base);if(ts.isIdentifier(lhs)){s.names.set(base,null);mutations.get(s.names)?.delete(base)};break}
        }
      }
    }
    if(ts.isCallExpression(node)){
      const expr=node.expression,prop=key(expr)
      const member=prop!==expr
      const method=ts.isElementAccessExpression(expr) && !ts.isStringLiteralLike(prop)?null:literal(prop)
      if(id(method)){
        const fields=[]
        let spread=false
        for(const arg of node.arguments){
          if(ts.isObjectLiteralExpression(arg) && arg.properties.some(ts.isSpreadAssignment))spread=true
          if(fields.length<256)fields.push(...objectFields(arg,scope))
        }
        const receiver=literal(expr.expression)
        const indexed=member && ts.isElementAccessExpression(expr.expression)
        let mutation
        if(member && id(receiver) && /^(?:mutate|mutateAsync|trigger|execute)$/.test(method)){
          for(let s=scope;s;s=s.parent)if(s.names.has(receiver)){
            mutation=mutations.get(s.names)?.get(receiver)
            break
          }
        }
        const verb=!member && /^(?:request|apiRequest|httpRequest|sendRequest)$/.test(method) &&
          node.arguments.length>=2 && ts.isStringLiteralLike(node.arguments[0])?node.arguments[0].text.toUpperCase():''
        const request=verb==='DELETE'?'delete':verb==='PATCH' || verb==='PUT'?'update':null
        const builder=!member && /(?:Input|Variables|FromFormValues|Groups|Payload|Options|Params|Schema)$/.test(method)
        add({method,mutation,builder,request,line:line(prop),fields,spread,scope:scope.path,member,receiver,indexed,
          local:receiver && resolve(scope,receiver)!==undefined,
          alias:!member && resolve(scope,method),hook:/^use[A-Z].*(?:Mutation|Query|Controller|Action)$/.test(method)})
      }
    }
    ts.forEachChild(node,child=>visit(child,scope,depth+1))
  }
  visit(tree,{path:[],names:new Map(),payloads:new Map()},0)
}

export function syntax(root,modules){
  need(typeof modules==='string' && isAbsolute(modules),'Use an absolute external node_modules path')
  const project=realpathSync.native(root),base=realpathSync.native(modules)
  need(boundary(project,base),'Parsers must be outside the project')
  const require=createRequire(import.meta.url)
  function load(path){
    const file=realpathSync.native(join(base,path))
    need(!boundary(base,file) && boundary(project,file) && lstatSync(file).isFile(),'Invalid parser location')
    return require(file)
  }
  let ts,Engine
  const cache=new Map()
  let size=0
  const versions={}
  const zero={parsed:0,fallback:0,calls:0,confirmed:0,added:0,excluded:0,reused:0}
  const stats={versions,...zero}
  function reset(){Object.assign(stats,zero)}
  function lookup(file,hash){
    const prior=cache.get(file)
    if(prior?.hash!==hash)return
    stats.reused++
    for(const [name,count] of Object.entries(prior.counts))stats[name]+=count
    return prior.rows
  }
  function analyze(file,source,records,gap,hash){
    const before={...stats}
    const calls=[],php=/\.php$/i.test(file)
    const add=c=>{if(calls.length>=12000)throw Error();calls.push(c)}
    if(php && !Engine){
      Engine=load('php-parser/src/index.js').Engine
      versions.php=load('php-parser/package.json').version
      need(typeof Engine==='function','Invalid PHP parser')
    }else if(!php && !ts){
      ts=load('typescript/lib/typescript.js')
      need(typeof ts.createSourceFile==='function','Invalid TS compiler')
      versions.typescript=ts.version
    }
    try{
      if(php)phpCalls(new Engine({parser:{version:'8.3'},ast:{withPositions:true}}),source,add)
      else scriptCalls(ts,file,source,add)
    }catch{
      stats.fallback++
      gap('ast-fallback')
      return records
    }
    stats.parsed++
    stats.calls+=calls.length
    const groups=new Map()
    for(const c of calls){
      const k=c.line+' '+c.method
      if(!groups.has(k))groups.set(k,[])
      groups.get(k).push(c)
    }
    const result=[]
    // A local helper may only prepare an argument for a later model save.
    const saves=new Set()
    const saveKey=(c,name)=>JSON.stringify([c.scope,name])
    if(php)for(let i=calls.length-1;i>=0;i--){
      const c=calls[i]
      if(c.method==='save' && id(c.receiver))saves.add(saveKey(c,c.receiver))
      const def=c.helpers?.get(c.method)
      if(c.receiver==='this' && def?.persists)c.prepares=true
      if(c.receiver==='this' && def?.assigns && !def.effect && id(c.argument) &&
        saves.has(saveKey(c,c.argument)))c.prepares=true
    }
    for(const r of records){
      const c=groups.get(r.line+' '+r.method)?.shift()
      if(!c || c.hook || c.prepares || c.builder){stats.excluded++;continue}
      c.used=true
      stats.confirmed++
      const transfer=r.kind==='update' && c.fields.some(f=>targetKey.test(f.name) && id(f.value) && destination.test(f.value))
      const restoresModel=php && c.method==='save' && c.scope.some(x=>/^(?:Restore|Untrash)[A-Z]/.test(x))
      const restore=r.kind==='update' && (restoresModel || c.fields.some(f=>/^deleted_?at$/i.test(f.name) && f.cleared))
      const trash=r.kind==='update' && c.fields.some(f=>/^deleted_?at$/i.test(f.name) && f.stamp)
      const override=trash?'delete':restore?'restore':transfer?'transfer':c.mutation || c.alias
      result.push({...r,syntax:php?'php':'typescript',...(override?{kind:override,
        reason:restoresModel?'ast-context':restore || trash?'ast-marker':transfer?'ast-destination':'ast-binding'}:
        c.indexed || c.local && c.receiver==='document'?{reason:'ast-receiver'}:{})})
    }
    const stack=php?(/\b(?:Illuminate\\|Eloquent|Route::)/.test(source)?'laravel':'php'):/\.[jt]sx$/i.test(file)?'react':'node'
    for(const c of calls){
      if(c.used || c.hook || c.prepares || c.builder)continue
      const context=c.scope.map(x=>x.replace(/^handle(?=[A-Z])/,'').replace(/_+$/,''))
      const editing=context.some(x=>/^(?:[Ee]dit|[Uu]pdate)(?:[A-Z_]|$)|(?:Edit|Update)$/.test(x))
      const moving=context.some(x=>/^(?:[Mm]ove|[Tt]ransfer)(?:[A-Z_]|$)|(?:Move|Transfer)$/.test(x))
      const restoring=context.some(x=>/^(?:restore|untrash)(?:[A-Z_]|$)|(?:Restore|Untrash)$/.test(x) || x==='Restore')
      const postRestore=restoring && c.method==='post' && /^(?:requests?|api|axios|http|client)$/i.test(c.receiver)
      const save=c.method==='save' && c.member && id(c.receiver)
      const contextKind=c.flush?'update':c.request || (postRestore?'restore':save && moving && c.fields.some(f=>targetKey.test(f.name))?'transfer':
        save && editing?'update':null)
      const saveEdit=c.spread && /^save[A-Z]/.test(c.method) && c.fields.some(f=>id(f.value) && destination.test(f.value))
      const kind=c.alias || c.mutation || contextKind || (saveEdit?'update':null) || (c.member && /^(?:touchIfTouching|touch|update|delete|restore|transfer|destroy|move|detach)$/.test(c.method) && command(c.method))
      if(!kind || /^(?:cache|state|window|set|map|clientCache|params|document|route|router|app|headers|classList|localStorage)$/i.test(c.receiver))continue
      stats.added++
      result.push({file,line:c.line,stack,method:c.method,kind,fields:c.fields.map(f=>f.name).slice(0,32),
        layer:c.member?'member':'call',syntax:php?'php':'typescript',
        reason:contextKind?'ast-context':c.alias || c.mutation?'ast-binding':c.conditional?'ast-conditional':'ast-call'})
    }
    if(hash){
      const bytes=Buffer.byteLength(JSON.stringify(result))
      const counts=Object.fromEntries(['parsed','calls','confirmed','added','excluded'].map(k=>[k,stats[k]-before[k]]))
      if(cache.size>=2048 || size+bytes>8388608){cache.clear();size=0}
      if(bytes<=8388608){cache.set(file,{hash,rows:result,counts});size+=bytes}
    }
    return result
  }
  return {analyze,stats,lookup,reset}
}
