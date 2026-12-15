import { canonical } from './reconciliation.mjs'
import { need,digest } from './progress.mjs'

// Infer sufficient lexicographic prefixes from ordered observations.
// Never use input position as a hidden tie-breaker.
export function inferPriority(samples,columns) {
  need(Array.isArray(samples) && samples.length && samples.length<=256 &&
    Array.isArray(columns) && columns.length && columns.length<=6 &&
    [...columns].every(k=>typeof k==='string' && k.trim() && k.length<=80) &&
    new Set(columns).size===columns.length,'Supply ranked samples and up to six candidate columns')
  const rows=canonical(samples)
  const types=new Map(), pairs=[]
  for(const list of rows) {
    need(Array.isArray(list) && list.length>=2 && list.length<=256,'Rank at least two alternatives per sample')
    for(const [i,row] of list.entries()) {
      need(row && typeof row==='object' && !Array.isArray(row),'Supply ranked records')
      for(const k of columns) {
        const v=row[k],type=typeof v
        need(Object.hasOwn(row,k) && ['string','number','boolean'].includes(type) &&
          (!types.has(k) || types.get(k)===type),'Resolve missing values, nulls and mixed types explicitly')
        types.set(k,type)
      }
      if(i) pairs.push(columns.map(k=>list[i-1][k]===row[k]?0:list[i-1][k]<row[k]?1:-1))
    }
  }
  need(pairs.length<=4096,'Split large ranking studies')
  const ties=pairs.filter(p=>p.every(n=>n===0)).length
  const candidates=[]
  let examined=0
  function visit(chain,left,rest) {
    if(!rest.length) {
      candidates.push(chain)
      return
    }
    for(const index of left) {
      let order=0, conflict=false
      const more=[]
      for(const p of rest) {
        need(++examined<=2000000,'Narrow the priority columns')
        if(!p[index])more.push(p)
        else if(order && order!==p[index]){conflict=true;break}
        else order=p[index]
      }
      if(!order || conflict) continue
      visit([...chain,{field:columns[index],order:order===1?'asc':'desc'}],left.filter(k=>k!==index),more)
    }
  }
  if(ties!==pairs.length)visit([],columns.map((_,i)=>i),pairs.filter(p=>p.some(n=>n)))
  const decision=ties===pairs.length?'review':!candidates.length?'conflict':
    ties || candidates.length!==1?'ambiguous':'inferred'
  return {decision,candidates,ties,pairs:pairs.length,pin:digest([columns,rows])}
}
