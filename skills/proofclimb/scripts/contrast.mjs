// Generate synthetic input combinations. Domains and evidence are data, never executable.
import { isDeepStrictEqual } from 'node:util'
import { pathToFileURL } from 'node:url'
import { digest, need } from './progress.mjs'
import { readObservations, shape } from './witness.mjs'

const record = x => x !== null && typeof x === 'object' && !Array.isArray(x)
const scalar = x => x === null || typeof x === 'boolean' ||
  (typeof x === 'string' && x.length <= 120) || (Number.isSafeInteger(x) && !Object.is(x,-0))
const inRange = (x,min,max) => Number.isInteger(x) && x >= min && x <= max
const key = x => /^[A-Za-z][\w.-]{0,47}$/.test(x) && !['constructor','prototype','__proto__'].includes(x)
const sum = rows => rows.reduce((a,b) => a + b,0)

function domain(spec) {
  need(record(spec) && spec.schema_version === '1' && record(spec.axes) &&
    Object.keys(spec).every(k => ['schema_version','axes','exclude','strength','budget'].includes(k)),
    'Expected a version 1 contrast domain')
  const {axes,exclude = [],strength = 2,budget = 24} = spec
  const names = Object.keys(axes).sort()
  need(inRange(names.length,2,10) && names.every(key),'Use 2 to 10 distinct field names')
  need([2,3].includes(strength) && strength <= names.length,'Use strength 2 or 3 within the field count')
  need(inRange(budget,1,128),'Budget must be an integer in 1..128')
  for (const name of names) {
    const values = axes[name]
    need(Array.isArray(values) && inRange(values.length,2,12) && values.every(scalar) &&
      new Set(values).size === values.length,'Expected 2 to 12 distinct scalar values per field')
  }
  const size = names.reduce((p,n) => p * axes[n].length,1)
  need(size <= 16384,'Domain exceeds 16384 combinations. Split it by a stable context.')
  need(Array.isArray(exclude) && exclude.length <= 64,'Supply at most 64 excluded patterns')
  const exclusions = exclude.map(row => {
    need(record(row) && Object.keys(row).length && Object.keys(row).every(n =>
      names.includes(n) && scalar(row[n]) && axes[n].includes(row[n])),'Invalid exclusion')
    return Object.entries(row).map(([name,value]) => [names.indexOf(name),axes[name].indexOf(value)])
  })
  return {names,axes,size,exclusions,strength,budget}
}

function groups(n, strength, indices = [], out = []) {
  if (indices.length === strength) out.push(indices)
  else for (let j = (indices.at(-1) ?? -1) + 1; j < n; j++) groups(n,strength,[...indices,j],out)
  return out
}

export function generate(spec) {
  const {names,axes,size,exclusions,strength,budget} = domain(spec)
  const sets = groups(names.length,strength)
  need(size * sets.length <= 600000, 'Too many interactions. Split the domain or reduce strength.')
  const columns = names.map(n => axes[n])
  const rows = [], ids = new Map(), singles = new Set()
  const input = (row, fields) => Object.fromEntries(fields.map(i => [names[i],columns[i][row[i]]]))
  const all = names.map((_,i) => i)
  // Compute feasible interactions from valid full rows, including constraints on a third field.
  for (let i = 0; i < size; i++) {
    let code = i
    const v = columns.map(col => { const j = code % col.length; code = Math.floor(code / col.length); return j })
    if (exclusions.some(ex => ex.every(([index,value]) => v[index] === value))) continue
    const features = sets.map((g,k) => {
      const token = g.reduce((x,j) => x * 12 + v[j],k)
      if (!ids.has(token)) ids.set(token,ids.size)
      return ids.get(token)
    })
    rows.push({v,features})
    for (const j of all) singles.add(j * 12 + v[j])
  }
  need(rows.length > 0,'Exclusions leave no valid cases')
  const seen = new Uint8Array(ids.size), chosen = [], cases = [], paired = new Set()
  const uncovered = new Set(singles)
  // Favor new values and interactions, then fill remaining slots with single-variable changes.
  for (let step = 0; step < Math.min(rows.length,budget); step++) {
    let best, bestScore = -1
    for (const row of rows) {
      if (row.used) continue
      let gain = 0, novel = 0
      for (const id of row.features) gain += 1 - seen[id]
      for (const j of all) if (uncovered.has(j * 12 + row.v[j])) novel++
      const near = row.neighbors?.some(n => !paired.has(n.index)) ? 2 : row.neighbors ? 1 : 0
      const score = (gain + novel * sets.length) * 4 + near
      if (score > bestScore) { bestScore = score; best = row }
    }
    const id = 'c' + String(step + 1).padStart(3,'0')
    const twin = best.neighbors?.find(n => !paired.has(n.index)) ?? best.neighbors?.[0]
    cases.push({id,input:input(best.v,all),...(twin ? {compare:{to:twin.id,field:names[twin.index]}} : {})})
    if (twin) paired.add(twin.index)
    best.used = true
    chosen.push(best)
    for (const f of best.features) seen[f] = 1
    for (const j of all) uncovered.delete(j * 12 + best.v[j])
    for (const row of rows) {
      if (row.used) continue
      let delta = -1
      for (const j of all) if (best.v[j] !== row.v[j]) {
        if (delta >= 0) { delta = -2; break }
        delta = j
      }
      if (delta >= 0) (row.neighbors ??= []).push({id,index:delta})
    }
  }
  const gaps = [], recorded = new Set()
  for (const row of rows) {
    if (gaps.length >= 10) break
    for (let i = 0; i < sets.length && gaps.length < 10; i++) {
      const id = row.features[i]
      if (!seen[id] && !recorded.has(id)) { gaps.push(input(row.v,sets[i])); recorded.add(id) }
    }
  }
  const coverage = {
    strength, feasible:rows.length, excluded:size-rows.length, selected:chosen.length,
    interactions:ids.size, covered:sum(seen), untested:rows.length-chosen.length,
    unpaired:all.filter(i => !paired.has(i)).map(i => names[i]),
    unavailable:all.flatMap(i => columns[i].flatMap((v,j) => singles.has(i*12+j) ? [] : [{field:names[i],value:v}])),
    missed_values:[...uncovered].map(x => ({field:names[Math.floor(x/12)],value:columns[Math.floor(x/12)][x%12]})),
    missing_examples:gaps
  }
  return {schema_version:'1',plan_sha256:digest({spec,cases}),coverage,cases}
}

function compare(plan, expectedFile, observedFile) {
  const {data:e,source_sha256:expected_sha256} = readObservations(expectedFile,12)
  const {data:o,source_sha256:observed_sha256} = readObservations(observedFile,12)
  shape(e,['plan_sha256','authority','values'],'expectations')
  shape(o,['plan_sha256','revision','values'],'observations')
  need(typeof e.authority === 'string' && e.authority.trim() && e.authority.length <= 256,'Identify the expectation source')
  need(typeof o.revision === 'string' && /^[0-9a-f]{64}$/.test(o.revision),'Expected a SHA-256 revision')
  const legal = new Set(plan.cases.map(c => c.id))
  function supported(x) {
    if (x === null || typeof x !== 'object')
      return typeof x !== 'number' || (Number.isFinite(x) && Math.abs(x) <= Number.MAX_SAFE_INTEGER)
    return Object.values(x).every(supported)
  }
  for (const r of [e,o]) {
    need(r.plan_sha256 === plan.plan_sha256,'Evidence belongs to a different plan')
    need(record(r.values) && Object.keys(r.values).every(k => legal.has(k)) && supported(r.values),
      'Use known case IDs and representable JSON values')
  }
  const missing = [], failed = [], passed = []
  for (const {id} of plan.cases) {
    if (!Object.hasOwn(e.values,id) || !Object.hasOwn(o.values,id)) missing.push(id)
    else if (!isDeepStrictEqual(e.values[id],o.values[id])) failed.push(id)
    else passed.push(id)
  }
  return {decision:failed.length ? 'mismatch' : missing.length ? 'incomplete' : 'matched',
    scope:'Recorded cases only. Verify the source of expected results and execution separately.',
    plan_sha256:plan.plan_sha256, expected_sha256, observed_sha256, revision:o.revision,
    coverage:plan.coverage,passed,failed,missing}
}

export function contrast(command,...files) {
  need(command === 'generate' ? files.length === 1 : command === 'check' && files.length === 3,
    'Usage: contrast generate DOMAIN.json | contrast check DOMAIN.json EXPECTED.json OBSERVED.json')
  const plan = generate(readObservations(files[0]).data)
  return command === 'generate' ? plan : compare(plan,files[1],files[2])
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const result = contrast(...process.argv.slice(2))
    console.log(JSON.stringify(result,null,2))
    if (result.decision && result.decision !== 'matched') process.exitCode = 2
  } catch (error) {
    console.log(JSON.stringify({decision:'review',reason:error.message}))
    process.exitCode = 2
  }
}
