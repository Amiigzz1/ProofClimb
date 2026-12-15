// Learn small candidate relations from observations and challenge them on
// separate groups. A relation that survives is still a hypothesis.
import { lstatSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual as same } from 'node:util'
import { canonical } from './reconciliation.mjs'
import { digest, need } from './progress.mjs'

const plain=x=>x && typeof x==='object' && !Array.isArray(x)
const tag=x=>typeof x==='string' && x.trim() && x===x.trim() && x.length<=128
const incomplete=x=>x===null || (typeof x==='object' && Object.values(x).some(incomplete))
const integral=xs=>xs.every(Number.isSafeInteger)
const tests={
  equal:(a,b)=>same(a,b),
  lessOrEqual:(a,b)=>integral([a,b])?a<=b:null,
  sum:(a,b,c)=>integral([a,b,c]) && Number.isSafeInteger(a+b)?a+b===c:null
}

export function learnRelations(input) {
  const data=canonical(input)
  need(plain(data) && Object.keys(data).length===2 && Buffer.byteLength(JSON.stringify(data))<=4194304,
    'Use discovery and validation samples up to 4 MiB')
  const {discovery,validation}=data
  const groups=new Set(), keys=new Set()
  let names
  for(const sample of [discovery,validation]) {
    need(Array.isArray(sample) && sample.length>=4 && sample.length<=512,'Use 4 to 512 rows per split')
    const local=new Set()
    for(const row of sample) {
      need(plain(row) && Object.keys(row).length===3 && tag(row.id) && tag(row.group) &&
        !keys.has(row.id) && !groups.has(row.group) && plain(row.values),
        'Use distinct observation IDs and disjoint groups across splits')
      keys.add(row.id)
      local.add(row.group)
      const fields=Object.keys(row.values)
      names??=fields
      need(names.length>=2 && names.length<=10 && fields.every(tag) && same(fields,names),
        'Use the same 2 to 10 observed fields on every row')
    }
    need(local.size>=4,'Use four independent groups per split')
    for(const name of local)groups.add(name)
  }
  const rules=[]
  const varying=names.filter(k=>{
    const column=discovery.map(r=>r.values[k])
    return !column.some(incomplete) && new Set(column.map(v=>JSON.stringify(v))).size>=3
  })
  function propose(kind,...fields) {
    const check=r=>fields.some(k=>incomplete(r.values[k]))?null:tests[kind](...fields.map(k=>r.values[k]))
    if(!discovery.every(r=>check(r)===true))return
    const observed=validation.map(check)
    const contradictions=observed.filter(v=>v===false).length
    const unknown=observed.filter(v=>v===null).length
    const diverse=fields.every(k=>new Set(validation.map(r=>JSON.stringify(r.values[k]))).size>=2)
    const result=contradictions?'contradicted':unknown || !diverse?'inconclusive':'candidate'
    rules.push({kind,fields,result,contradictions,unknown,
      first:validation[observed.indexOf(contradictions?false:null)]?.id??null})
  }
  for(const [i,a] of varying.entries())for(const b of varying.slice(i+1)) {
    const count=rules.length
    propose('equal',a,b)
    if(rules.length===count) {
      propose('lessOrEqual',a,b)
      propose('lessOrEqual',b,a)
    }
    for(const c of varying)if(c!==a && c!==b)propose('sum',a,b,c)
  }
  return {decision:'review',discovery:discovery.length,validation:validation.length,rules,pin:digest(data)}
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try {
    const file=process.argv[2]
    need(process.argv.length===3 && lstatSync(file).isFile() && lstatSync(file).size<=4194304,
      'Supply observations FILE.json')
    console.log(JSON.stringify(learnRelations(JSON.parse(readFileSync(file,'utf8')))))
  } catch {
    console.log(JSON.stringify({decision:'review',error:'Check file size, JSON rows, groups and splits'}))
    process.exitCode=2
  }
}
