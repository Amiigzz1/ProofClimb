import { digest, need } from './progress.mjs'
import { isDeepStrictEqual as equal } from 'node:util'

// Lossy JSON (e.g. sparse arrays and rounded integer IDs) cannot be evidence.
export function canonical(value,depth=0) {
  need(depth<=32,'Split nested observations')
  if(value===null || typeof value==='string'||typeof value==='boolean') return value
  if(typeof value==='number') {
    need(Number.isFinite(value) && !Object.is(value,-0) && (!Number.isInteger(value) || Number.isSafeInteger(value)),
      'Use exact JSON numbers and strings for large IDs')
    return value
  }
  const array=Array.isArray(value)
  need(value && typeof value==='object' && (array || Object.getPrototypeOf(value)===Object.prototype),'Use plain JSON data')
  const keys=Object.keys(value)
  need(Reflect.ownKeys(value).length===keys.length+(array?1:0) && (!array || keys.length===value.length) &&
    keys.every((k,i)=>(!array || k===String(i)) && 'value' in Object.getOwnPropertyDescriptor(value,k)),'Use dense plain data')
  return array ? value.map(v=>canonical(v,depth+1))
    : Object.fromEntries(keys.sort().map(k=>[k,canonical(value[k],depth+1)]))
}

// Exact bag comparison cancels identical copies before pairing changed values
// within a key. Ambiguous duplicate groups remain unpaired.
export function reconcile(expected,actual,options={}) {
  need(Object.getPrototypeOf(options)===Object.prototype &&
    Reflect.ownKeys(options).every(k=>['keys','ordered','unique','limit'].includes(k)),'Unknown reconciliation option')
  const {keys=[],ordered=false,unique=false,limit=20}=options
  need(Array.isArray(expected) && Array.isArray(actual) && expected.length+actual.length<=65536 &&
    Array.isArray(keys) && keys.length<=16 && [...keys].every(k=>typeof k==='string' && k.length>0) &&
    new Set(keys).size===keys.length && typeof ordered==='boolean' && typeof unique==='boolean' &&
    Number.isSafeInteger(limit) && limit>=0 && limit<=256,'Check row limits, key names and options')
  const groups=new Map(), examples=[], pins=[]
  let duplicates=0, missing=0, extra=0, changed=0, bytes=0
  function add(rows,side) {
    const order=[]
    for(const value of rows) {
      const row=canonical(value)
      const raw=JSON.stringify(row)
      bytes+=Buffer.byteLength(raw)
      need(bytes<=16777216,'Split large data sets')
      const id=keys.length?JSON.stringify(keys.map(k=>{
        need(row!==null && typeof row==='object' && Object.hasOwn(row,k) &&
          ['string','number','boolean'].includes(typeof row[k]),'Missing, null or composite identity')
        return row[k]
      })):raw
      const group=groups.get(id) ?? [[],[]]
      group[side].push(raw)
      groups.set(id,group)
      order.push(raw)
    }
    pins.push(digest(ordered?order:order.sort()))
    return order
  }
  const left=add(expected,0), right=add(actual,1)
  const sample=(kind,a,b)=>{if(examples.length<limit) examples.push({kind,expected:a,actual:b})}
  for(const [a,b] of groups.values()) {
    if(a.length>1 || b.length>1) duplicates++
    const counts=new Map()
    for(const v of b) counts.set(v,(counts.get(v)??0)+1)
    const unmatched=[]
    for(const v of a) {
      if(counts.get(v)) counts.set(v,counts.get(v)-1)
      else unmatched.push(v)
    }
    if(keys.length && a.length===1 && b.length===1 && unmatched.length===1) {
      changed++
      sample('changed',JSON.parse(a[0]),JSON.parse(b[0]))
      continue
    }
    missing+=unmatched.length
    for(const v of unmatched) sample('missing',JSON.parse(v),null)
    for(const [v,n] of counts) if(n) {
      extra+=n
      sample('extra',null,JSON.parse(v))
    }
  }
  const reordered=ordered && !(missing+extra+changed) && !equal(left,right)
  const decision=missing+extra+changed || reordered ? 'different'
    : unique && duplicates || !left.length && !right.length ? 'review' : 'matched'
  return {decision,missing,extra,changed,duplicates,reordered,examples,
    pin:digest([keys,ordered,unique,pins])}
}
