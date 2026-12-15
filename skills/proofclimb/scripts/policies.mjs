// Mine evidence for review. A candidate never approves its own expectation.
import { pathToFileURL } from 'node:url'
import { digest,need } from './atlas-scan.mjs'
import { docs,tests } from './research.mjs'
import { operations } from './operations.mjs'

const kinds={
  restore:/\b(?:restor(?:e[ds]?|ing|ation)|undelet\w*|recover\w*|reinstate\w*|untrash\w*|unarchive\w*|reopen\w*)\b|استرجاع|استعاد|يستعيد|إعادة فتح/u,
  transfer:/\b(?:mov(?:e[sd]?|ing)|transfer\w*|reassign\w*|relocat\w*|migrat\w*|chang(?:e[sd]?|ing) (?:the )?owner|new owner|ownership|merge[ds]?|drag and drop)\b|نقل|تحويل|تغيير المالك|إعادة تعيين|دمج/u,
  delete:/\b(?:delet\w*|remov\w*|destroy\w*|purg\w*|trash\w*|eras\w*|discard\w*|database missing)\b|حذف|إزال|يمسح/u,
  update:/\b(?:updat\w*|edit(?:s|ing|ed)?|patch\w*|modif\w*|chang(?:e[sd]?|ing)|unchanged|overwrite\w*|renam\w*|replac\w*|recalculat\w*)\b|تعديل|تحديث|تغيير/u
}
const forbidden=/\b(?:cannot|can't|must not|must never|not allowed|may not|can no longer|should not|never|forbid\w*|disallow\w*|prohibit\w*|prevent\w*|reject\w*|denied|disabled|not permitted|fails? to|does not|do not|won't|shouldn't|unable to)\b|لا (?:يجب|يمكن|يجوز|يسمح)|ممنوع|يمنع/u
const positive=/\b(?:can|may|must|should|shall|allow\w*|enable\w*|always|required|only|permitted|supports?)\b|يجب|يسمح|يمكن|لازم/u
const assertLine=/\b(?:assert\w*|expect\w*|verify\w*|should\w*|toBe\w*|toEqual|toHave\w*|throws|raises|it|test\w*|describe|given|when|then)\b/i
const privateLine=/password|secret|token|bearer|credential|authorization|private.?key|api.?key|@|https?:\/\/|[A-Za-z0-9+/_-]{48}/i
const history=/(?:^|\/)(?:changes?|changelog[s]?|news|history|release[s]?|release[-_ ]?notes|upgrading)(?:[./_-]|$)/i
function words(text) {
  return text.replace(/([a-z0-9])([A-Z])/g,'$1 $2').replace(/[_-]+/g,' ').toLowerCase()
    .replace(/[^\p{L}\p{N}' ]/gu,' ').replace(/\s+/g,' ').trim()
}
const noise=new Set('the and for from into when after before this that can could will may should must not test assert expect only are does with have then but you our any database true false value has was can never cannot allow allowed function public private static return void null required should throws forbid prevent field all item record same also now use new old data soft hard request change'.split(' '))
function terms(text) {
  return [...new Set(words(text).split(' ').filter(x=>x.length>=3 && !noise.has(x) &&
    !Object.values(kinds).some(p=>p.test(x)) && !/^\d+$/.test(x))
    .map(x=>x.replace(/([a-z]{3,})s$/,'$1')))].slice(0,14)
}
function match(text) {
  const list=Object.keys(kinds).filter(k=>kinds[k].test(text))
  if(list.includes('restore') && list.includes('delete') && /\b(?:soft delet\w*|un delete|from trash)\b/.test(text) &&
     !/\b(?:delete or restore|delete and restore|both delete|restore or delete|restore and delete)\b/.test(text))
    return list.filter(k=>k!=='delete')
  if(list.includes('transfer') && !/updat|edit|modif|تعديل|تحديث/.test(text))return list.filter(k=>k!=='update')
  return list
}

function evidence(file,source,add,gap){
  const git=/(?:^|\/)(?:git-)?history\.json$/i.test(file)
  const type=git || history.test(file) && !tests.test(file)?'history':tests.test(file)?'test':docs.test(file)?'documentation':null
  if(!type)return
  let lines
  if(git){
    try{
      const rows=JSON.parse(source)
      need(Array.isArray(rows) && rows.length<=10000 && rows.every(r=>typeof r?.commit==='string' && /^[\da-f]{7,64}$/i.test(r.commit) &&
        typeof r.subject==='string' && !/[\r\n]/.test(r.subject)),'Bad history')
      lines=rows.map(({commit,subject})=>({commit,raw:subject}))
    }catch{return gap('invalid-history')}
  }else lines=source.split(/\r?\n/).map(raw=>({raw}))
  let section,context,testTitle,fence
  for(const [idx,{raw,commit}] of lines.entries()){
    const line=idx+1
    if(!raw.trim())continue
    if(type!=='test'){
      const marker=/^\s*(\x60{3,}|~{3,})/.exec(raw)?.[1]
      if(marker && (!fence || marker.startsWith(fence))){fence=fence?null:marker;continue}
      if(fence)continue
    }
    if(raw.length>1200){gap('skipped-line');continue}
    const snippet=raw.replace(/\s+by\s+\[@[\w.-]+\]\(https:\/\/github\.com\/[^)]+\)\s+in\s+https:\/\/github\.com\/\S+\s*$/i,'').replace(/\[[^\]\r\n]{0,160}\]\(https?:\/\/[^)\s]+\)/gi,'[link]').replace(/\s+by\s+@[\w.-]+\s+in\s+https:\/\/github\.com\/\S+\s*$/i,'').trim()
    // Keep descriptive test identifiers, retaining all other private-line checks.
    const title=type==='test' && /^(?:(?:public|private|protected|async|static)\s+)*(?:function|def)\s+(test_\w+)\s*\(/.exec(snippet)
    const check=title?snippet.replace(title[1],title[1].split('_').join(' ')):snippet
    if(privateLine.test(check)){gap('skipped-line');continue}
    const text=words(snippet)
    if(!text)continue
    const head=/^#{1,6}\s/.test(snippet)
    if(head)section={line,text}
    if(type==='test' && /^(?:\/\/|#|\/\*|\*)/.test(snippet))continue
    const assertion=type==='test' && assertLine.test(snippet.replace(/(['"]).*?\1/g,''))
    const definition=type==='test' && /(?:\b(?:def|function|it|describe|test)\s*[(\w]|\btest[_A-Z])/.test(snippet)
    if(definition){context=null;testTitle=null}
    // Values inside assertions can name other operations. Prefer the
    // operation under test when the assertion itself is generic.
    const subject=assertion && !definition?words(snippet.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g,' ')):text
    let found=match(subject)
    if(!found.length && !assertion && !positive.test(text) && !forbidden.test(text))continue
    if(type==='test' && found.length && !assertion)context={line,text}
    const parent=type==='test'?(context && line-context.line<=12?context:testTitle):section
    const inherited=!found.length && parent && line-parent.line<=(parent===testTitle?60:12) && line>parent.line
    if(inherited)found=match(parent.text)
    if(!found.length || (type==='test' && !assertion))continue
    if(definition)testTitle={line,text}
    // If only the test title supplied the action, avoid treating a setup
    // assertion as its outcome when that action is still ahead.
    if(type==='test' && inherited && !context && parent===testTitle){
      let setup=false
      for(const later of lines.slice(idx+1,idx+17)){
        if(later.raw.length>1200 || /\b(?:def|function|it|test|describe)\s*[(\w]/.test(later.raw))break
        const call=/(?:->|\.|::)(\w+)\s*\(/g
        for(const token of later.raw.matchAll(call)){
          if(!/^assert/i.test(token[1]) && match(words(token[1])).some(k=>found.includes(k)))setup=true
        }
      }
      if(setup)continue
    }
    const modality=forbidden.test(subject)?'restrict':positive.test(subject)?'permit-or-require':
      type==='test'?'example':type==='history'?'change':'description'
    const topic=terms(inherited?parent.text:text)
    for(const kind of found){
      const reference=commit?{file,commit,record:line}:{file,line}
      const anchor=inherited?parent.line:null
      const quote=snippet.slice(0,240)
      const id=digest(JSON.stringify([reference,kind,raw,anchor]))
      add({id,...reference,anchor,kind,type,modality,topic,quote,clipped:snippet.length>240,
        authority:'learned',status:'review'})
    }
  }
}

export function collect(dir, parser) {
  const candidates=[],reached=new Set(),skips=new Map()
  const impl=operations(dir,(file,source)=>{
    if(candidates.length>=4000){reached.add('candidates');return}
    evidence(file,source,item=>{
      if(candidates.length<4000)candidates.push(item)
      else reached.add('candidates')
    },reason=>skips.set(reason,(skips.get(reason)||0)+1))
  },parser)
  const {revision,scanned,skipped}=impl
  const index=new Map()
  for(const s of impl.sites){
    const tokens=terms([s.receiver,s.model,s.handler,s.method,...s.fields].filter(Boolean).join(' '))
    for(const token of tokens){
      const key=s.kind+' '+token
      if(!index.has(key))index.set(key,[])
      const ids=index.get(key)
      if(ids.length<32)ids.push(s.id)
      else reached.add('site-index')
    }
  }
  const groups=new Map()
  for(const c of candidates){
    const ids=new Set(c.topic.flatMap(t=>index.get(c.kind+' '+t) || []))
    if(ids.size>8)reached.add('suggested-sites')
    c.sites=[...ids].slice(0,8)
    if(!c.topic.length || !['restrict','permit-or-require'].includes(c.modality))continue
    const key=c.kind+' '+[...c.topic].sort().join(' ')
    if(!groups.has(key))groups.set(key,{kind:c.kind,topic:c.topic,restrict:[],positive:[]})
    const g=groups.get(key)
    g[c.modality==='restrict'?'restrict':'positive'].push(c.id)
  }
  const conflicts=[...groups.values()].filter(g=>g.restrict.length && g.positive.length)
  const policy={revision,scanned,skipped,reached:[...new Set([...impl.reached,...reached])],
    status:'review',candidates,conflicts,skips:Object.fromEntries(skips),sourceGaps:impl.gaps,
    limits:['Topics and polarity are retrieval hints. Check scope, precedence, language and applicable version before using judge.',
      'Examples, history and comments cannot approve policy. Suggested sites are lexical overlap, never execution evidence.']}
  return {impl,policy}
}

export function policies(dir){return collect(dir).policy}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  try {need(process.argv.length===3,'policies ROOT');console.log(JSON.stringify(policies(process.argv[2])))}
  catch {console.log(JSON.stringify({decision:'review',error:'Supply policies ROOT for a stable readable project directory.'}));process.exitCode=2}
}
