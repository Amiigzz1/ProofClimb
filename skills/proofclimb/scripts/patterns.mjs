// Only mine ordered synthetic cases. Observed adjacency does not imply a business rule.
import { need } from './progress.mjs'

function encode(traces) {
  need(Array.isArray(traces) && traces.length<=256,'Supply up to 256 synthetic traces')
  const tokens = new Set()
  for (const trace of traces) {
    need(Array.isArray(trace) && trace.length<=64,'Supply up to 64 actions in each trace')
    for (const token of trace) {
      need(typeof token==='string' && token.length>0 && token.length<=128,'Invalid action in trace')
      tokens.add(token)
    }
  }
  // At most 16,384 symbols. Single UTF-16 units make slices unambiguous even for
  // multi-character actions and keep tie breaking independent of case order.
  const labels = [...tokens].sort()
  const ids = new Map(labels.map((label,i)=>[label,String.fromCharCode(i)]))
  return {labels, cases:traces.map(trace=>trace.map(t=>ids.get(t)).join(''))}
}

function windows(cases,width) {
  const byKey = new Map()
  for (const [index,trace] of cases.entries()) {
    const run = []
    for (let i=0;i+width<=trace.length;i++) {
      const key = trace.slice(i,i+width)
      if (!byKey.has(key)) byKey.set(key,{key,last:-1,support:0,count:0,repeats:1})
      const row = byKey.get(key)
      row.count++
      if (row.last!==index) {
        row.support++
        row.last = index
      }
      // Count every overlapping occurrence, but advance a full width for a repeat.
      run[i] = i>=width && trace.slice(i-width,i)===key ? 1+run[i-width] : 1
      row.repeats = Math.max(row.repeats,run[i])
    }
  }
  return [...byKey.values()]
}

function rank(a,b) {
  return b.repeats-a.repeats || b.support-a.support || b.count-a.count ||
    a.key.length-b.key.length || (a.key<b.key ? -1 : a.key>b.key ? 1 : 0)
}

export function minePatterns(traces,{limit=32}={}) {
  need(Number.isSafeInteger(limit) && limit>=0 && limit<=256,'Use a pattern limit from 0 to 256')
  const {labels,cases} = encode(traces)
  if (!limit) return []
  const cycles = [], groups = []
  for (const width of [2,3,4,5,6,7,8,9,10,11,12,1]) {
    const rows = windows(cases,width)
    // A small output should preserve both direct transitions and long blocks.
    // Only the strongest candidates of each width can enter the final selection.
    const best = rows.sort(rank).slice(0,limit)
    groups.push(best)
    for (const row of best) if (row.repeats>1) cycles.push(row)
  }
  const picked = new Set()
  function take(row) {
    if (row && picked.size<limit) picked.add(row)
  }
  cycles.sort(rank)
  for (let i=0;i<limit && picked.size<limit;i++) {
    take(cycles[i])
    for (const group of groups) take(group[i])
  }
  return [...picked].map(({key,support,count,repeats})=>({
    steps:Array.from(key,c=>labels[c.charCodeAt(0)]),support,count,repeats
  }))
}
