// Small finite domains for synthetic business rules. No source loading or expression evaluation.
import { need, digest } from './progress.mjs'
import { label, shape } from './witness.mjs'

const int = (n,a,b)=>Number.isSafeInteger(n) && n>=a && n<=b
const record = x=>x && typeof x==='object' && Object.getPrototypeOf(x)===Object.prototype
const inverse = {'<':'>=','<=':'>','=':'!=','!=':'=','>=':'<','>':'<='}
const fits = (op,lo,hi,b)=>({
  '<':lo<b,'<=':lo<=b,'=':lo<=b && b<=hi,'!=':lo!==b || hi!==b,'>=':hi>=b,'>':hi>b
})[op]

function inputs(domains) {
  need(record(domains) && int(Object.keys(domains).length,1,12),'Use 1 to 12 integer domains')
  const vars = []
  for (const [name,values] of Object.entries(domains)) {
    need(label(name) && Array.isArray(values) && int(values.length,1,64) &&
      [...values].every(x=>int(x,-1000000,1000000)) && new Set(values).size===values.length,
    'Use distinct small integers in each named domain')
    const sorted = [...values].sort((a,b)=>a-b)
    vars.push({name,values:sorted,low:sorted[0],high:sorted.at(-1)})
  }
  return vars.sort((a,b)=>a.values.length-b.values.length)
}

function condition(vars,row) {
  shape(row,['terms','op','value'],'linear condition')
  const {terms,op,value} = row
  need(record(terms) && Object.keys(terms).length>0 && typeof op==='string' && Object.hasOwn(inverse,op) &&
    int(value,-1e12,1e12),'Use a supported linear comparison')
  const pairs = Object.entries(terms).map(([name,c])=>{
    const v = vars.find(x=>x.name===name)
    need(v && int(c,-1000000,1000000) && c!==0,'Use known variables and nonzero integer coefficients')
    return [v,c]
  })
  // At most 12 products of magnitude 10^12, all exactly representable.
  function possible(values) {
    let lo=0, hi=0
    for (const [{name,low,high},c] of pairs) {
      if (Object.hasOwn(values,name)) {
        lo += values[name]*c
        hi += values[name]*c
      } else {
        lo += (c<0 ? high : low)*c
        hi += (c<0 ? low : high)*c
      }
    }
    return fits(op,lo,hi,value)
  }
  return {rule:{terms:Object.fromEntries(pairs.map(([v,c])=>[v.name,c])),op,value},possible}
}

function options(config) {
  need(record(config) && Object.keys(config).every(k=>['budget','limit'].includes(k)),'Check solver options')
  const {budget=4096,limit=32} = config
  need(int(budget,1,65536) && int(limit,1,256),'Use a node budget of 1 to 65536 and a limit of 1 to 256')
  return {budget,limit}
}

function search(vars,conditions,budget,limit) {
  const values = {}, models = []
  let visited=0,pruned=0,complete=true
  function visit(i) {
    if (visited===budget || models.length===limit) { complete=false; return }
    visited++
    if (conditions.some(c=>!c.possible(values))) { pruned++; return }
    if (i===vars.length) { models.push({...values}); return }
    const {name,values:domain} = vars[i]
    for (const n of domain) {
      values[name] = n
      visit(i+1)
      if (!complete) break
    }
    delete values[name]
  }
  visit(0)
  return {models,visited,pruned,complete}
}

export function solveFinite(domains,conditions,config={}) {
  const vars = inputs(domains)
  const {budget,limit} = options(config)
  need(Array.isArray(conditions) && conditions.length<=64,'Use up to 64 conditions')
  const result = search(vars,Array.from(conditions,x=>condition(vars,x)),budget,limit)
  return {...result,decision:result.models.length ? 'sat' : result.complete ? 'unsat' : 'unknown'}
}

// Explore a pure rule written in terms of fork(linearComparison). Only declared forks are symbolic.
// Each unexplored sibling inherits the path up to that decision and negates just that guard.
export function branchCases(domains,program,config={}) {
  const vars = inputs(domains)
  const {budget,limit} = options(config)
  need(typeof program==='function','Supply a synchronous branch model')
  const queue = [[]], scheduled = new Set(['']), covered = new Set(), cases = []
  const signatures = new Map()
  let visited=0,pruned=0,infeasible=0
  function run(model) {
    const path = []
    let bits = ''
    const result = program(input=>{
      need(path.length<32,'Use up to 32 decisions per branch path')
      const {rule,possible} = condition(vars,input)
      const yes = possible(model)
      const tag = digest(rule)
      need(!signatures.has(bits) || signatures.get(bits)===tag,'Branch condition changed during replay')
      signatures.set(bits,tag)
      path.push({rule,yes})
      bits += yes ? '1' : '0'
      return yes
    })
    need(label(result),'Return a stable outcome label from each branch')
    return {path,bits,result}
  }
  while (queue.length && visited<budget && cases.length<limit) {
    const prefix = queue.shift()
    const key = prefix.map(x=>x.yes?'1':'0').join('')
    if (covered.has(key)) continue
    const cs = prefix.map(({rule,yes})=>condition(vars,yes?rule:{...rule,op:inverse[rule.op]}))
    const answer = search(vars,cs,budget-visited,1)
    visited += answer.visited
    pruned += answer.pruned
    if (!answer.models.length) {
      if (!answer.complete) { queue.unshift(prefix); break }
      infeasible++
      continue
    }
    const model = answer.models[0]
    const {path,bits,result} = run(model)
    need(bits.startsWith(key) && digest({path,bits,result})===digest(run(model)),'Unstable symbolic path')
    cases.push({model,path,result})
    for (const [i,{rule,yes}] of path.entries()) {
      covered.add(bits.slice(0,i+1))
      const sibling = bits.slice(0,i)+(yes?'0':'1')
      if (!scheduled.has(sibling) && !covered.has(sibling)) {
        queue.push([...path.slice(0,i),{rule,yes:!yes}])
        scheduled.add(sibling)
      }
    }
  }
  const pending = queue.filter(p=>!covered.has(p.map(x=>x.yes?'1':'0').join(''))).length
  return {cases,visited,pruned,infeasible,pending,complete:pending===0}
}
