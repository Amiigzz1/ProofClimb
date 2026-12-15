// A branch identity includes the recording format, source revision and file.
// Combining different builds can make a missing alternative look covered.
import { need, digest } from './progress.mjs'

const name = s=>typeof s==='string' && s.trim() && s.length<=256
const int = (x,lo,hi)=>Number.isSafeInteger(x) && x>=lo && x<=hi
const labels = (a,n)=>Array.isArray(a) && a.length<=n && [...a].every(name) && new Set(a).size===a.length
const plain = v=>v && Object.getPrototypeOf(v)===Object.prototype

export function branchEvidence(format,revision,file,report) {
  need(/^[a-f0-9]{64}$/.test(revision) && typeof revision==='string' && name(file) && plain(report),
    'Supply a source SHA-256, file label and one file report')
  const hit = [], missing = [], seen = new Set()
  function branch(covered,identity) {
    const id = digest([format,revision,file,...identity])
    need(!seen.has(id) && seen.size<16384,'Duplicate or excessive branch identities')
    seen.add(id)
    ;(covered ? hit : missing).push(id)
  }
  if (format==='coverage.py') {
    for (const key of ['executed_branches','missing_branches']) {
      const pairs = report[key]
      need(Array.isArray(pairs) && pairs.length<=16384,'Enable branch measurement')
      for (const p of pairs) {
        need(Array.isArray(p) && p.length===2 && Number.isSafeInteger(p[0]) && p[0]>0 &&
          Number.isSafeInteger(p[1]) && p[1]!==0,'Use a source and destination arc')
        branch(key==='executed_branches',p)
      }
    }
  } else {
    const {branchMap,b} = report
    need(format==='istanbul' && plain(branchMap) && plain(b) &&
      Object.keys(branchMap).length===Object.keys(b).length,'Supply matching Istanbul branch maps and counters')
    for (const [id,m] of Object.entries(branchMap)) {
      need(name(id) && plain(m) && Array.isArray(m.locations) && m.locations.length &&
        Object.hasOwn(b,id) && Array.isArray(b[id]) && b[id].length===m.locations.length,
        'Match every branch location to a counter')
      for (const loc of m.locations) {
        const valid = pos=>plain(pos) && Number.isSafeInteger(pos.line) && pos.line>0 &&
          Number.isSafeInteger(pos.column) && pos.column>=0
        need(plain(loc) && valid(loc.start) && valid(loc.end) &&
          (loc.start.line<loc.end.line || (loc.start.line===loc.end.line && loc.start.column<=loc.end.column)),
          'Use complete ordered branch spans')
      }
      const layout = digest(m.locations.map(({start:a,end:b})=>[a.line,a.column,b.line,b.column]))
      for (const [i,n] of b[id].entries()) {
        need(Number.isSafeInteger(n) && n>=0,'Use nonnegative branch counters')
        branch(n>0,[id,layout,i])
      }
    }
  }
  return {hit:hit.sort(),missing:missing.sort()}
}

// Greedy weighted set cover with hard constraints. An uncovered goal stays
// visible even when every available test has run. Ties preserve input order.
export function selectChecks(cases,options={}) {
  need(Array.isArray(cases) && cases.length && cases.length<=1024 && plain(options) &&
    Object.keys(options).every(k=>['limit','budget','required','goals','covered','changed','exact'].includes(k)),
    'Supply 1 to 1024 cases and known selection options')
  const {limit=cases.length,budget=1000000000,required=[],goals=[],covered=[],changed=[],exact=false} = options
  need(typeof exact==='boolean' && (!exact || cases.length<=12),'Exact selection is limited to 12 cases')
  need(int(limit,1,1024) && int(budget,1,1000000000) && labels(required,1024) &&
    labels(goals,16384) && labels(covered,16384) && labels(changed,1024),'Invalid selection limits or targets')
  const remaining = new Map(), impacts = new Set(changed), mandatory = new Set(required)
  const wanted = new Set(goals), previous = new Set(covered)
  let links = 0
  for (const row of cases) {
    need(plain(row) && Object.keys(row).every(k=>['id','cost','covers','depends'].includes(k)) &&
      name(row.id) && !remaining.has(row.id) && int(row.cost,1,1000000) &&
      labels(row.covers,1200) && (row.depends===undefined || labels(row.depends,1024)),
      'Use distinct test names, positive integer costs and distinct feature labels')
    links+=row.covers.length+(row.depends?.length ?? 0)
    need(links<=65536,'Split large incidence matrices')
    // A missing dependency map is not evidence that the test is unaffected.
    if (changed.length && (!row.depends?.length || row.depends.some(d=>impacts.has(d)))) mandatory.add(row.id)
    remaining.set(row.id,row)
    if (!goals.length) for (const c of row.covers) wanted.add(c)
  }
  const selected = [], missing = new Set([...wanted].filter(x=>!previous.has(x)))
  let spent = 0
  function add(row) {
    need(row && spent+row.cost<=budget && selected.length<limit,'Required checks are missing or over budget')
    selected.push(row.id)
    spent+=row.cost
    remaining.delete(row.id)
    for (const id of row.covers) missing.delete(id)
  }
  for (const id of mandatory) add(remaining.get(id))
  if (exact) {
    // Depth-first enumeration with reversible coverage counters. Maximize
    // distinct targets, then minimize total cost and case count, in that order.
    const rows = [...remaining.values()]
    const counts = new Map()
    const current = []
    let best = [], gain = 0, cost = 0
    function visit(at,used) {
      if (counts.size>gain || (counts.size===gain && (used<cost ||
        (used===cost && current.length<best.length)))) {
        best = [...current]
        gain = counts.size
        cost = used
      }
      if (counts.size===missing.size || current.length+selected.length===limit) return
      for (let i=at;i<rows.length;i++) {
        const row = rows[i]
        if (spent+used+row.cost>budget) continue
        current.push(row)
        for (const k of row.covers) if (missing.has(k)) counts.set(k,(counts.get(k) ?? 0)+1)
        visit(i+1,used+row.cost)
        for (const k of row.covers) if (missing.has(k)) {
          if (counts.get(k)===1) counts.delete(k)
          else counts.set(k,counts.get(k)-1)
        }
        current.pop()
      }
    }
    visit(0,0)
    best.forEach(add)
  }
  while (!exact && missing.size && selected.length<limit && spent<budget) {
    let best, gain=0
    for (const row of remaining.values()) {
      if (spent+row.cost>budget) continue
      let score=0
      for (const id of row.covers) if (missing.has(id)) score++
      if (score && (!best || score*best.cost>gain*row.cost)) { best=row; gain=score }
    }
    if (!best) break
    add(best)
  }
  return {selected,spent,omitted:[...remaining.keys()],missing:[...missing],goals:wanted.size,
    decision:missing.size || !wanted.size ? 'review' : 'covered'}
}
