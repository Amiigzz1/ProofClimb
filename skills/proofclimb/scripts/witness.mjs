// Compare recorded results only. Each named assertion can witness one isolated fault.
import { lstatSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { digest, need } from './progress.mjs'

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const label = value => typeof value === 'string' && /^[a-z][a-z0-9._-]{0,63}$/.test(value) &&
  !['constructor','prototype'].includes(value)
const fingerprint = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
export const outcomes = Object.freeze(['pass','assertion','error','blocked'])
export function shape(value, fields, section) {
  need(object(value) && Object.keys(value).length === fields.length &&
    fields.every(key => Object.hasOwn(value,key)), 'Missing or unexpected field in ' + section)
}

export function validateRun(row, field) {
  shape(row,['variant','revision','suite','environment',field],'run')
  need([row.revision,row.suite,row.environment].every(fingerprint),'Use lowercase SHA-256 for revision, suite and environment')
}

function parse(raw, maxDepth, canonicalNumbers) {
  let input, data
  try {
    input = new TextDecoder('utf-8',{fatal:true}).decode(raw)
    data = JSON.parse(input)
  } catch {
    throw new Error('Expected UTF-8 JSON for recorded observations')
  }
  if (canonicalNumbers) {
    // Compare lexical tokens before treating rounded or underflowed numbers as evidence.
    for (const [token] of input.matchAll(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/gu)) {
      if (!token.startsWith('"')) need(JSON.stringify(Number(token))===token,
        'Use canonical JSON number tokens. Store exact decimals as strings')
    }
  }
  // JSON.parse silently keeps the last occurrence, including escaped aliases of a key.
  const stack = []
  for (const [token] of input.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}\[\]]/gu)) {
    if (token === '{' || token === '[') stack.push(new Set())
    else if (token === '}' || token === ']') stack.pop()
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0,-1))
      need(!stack.at(-1).has(key),'Duplicate JSON key')
      stack.at(-1).add(key)
    }
    need(stack.length <= maxDepth,'Too many nested objects in matrix')
  }
  return data
}

function validate(data) {
  shape(data,['schema_version','faults','guards','runs'],'matrix')
  need(data.schema_version === '1','Use witness schema version "1"')
  const {faults,guards,runs} = data
  need(Array.isArray(faults) && faults.length > 0 && faults.length <= 64,'Supply 1 to 64 faults')
  need(Array.isArray(guards) && faults.length + guards.length <= 128,'Supply at most 128 checks including guards')
  for (const fault of faults) shape(fault,['id','check'],'fault')
  const variants = ['baseline','clean',...faults.map(f => f.id),'candidate']
  const checks = [...faults.map(f => f.check),...guards]
  need(variants.every(label) && new Set(variants).size === variants.length,'Use distinct, non-reserved fault IDs')
  need(checks.every(label) && new Set(checks).size === checks.length,'Use distinct check IDs across faults and guards')
  need(Array.isArray(runs) && runs.length <= variants.length,'Supply at most one run per variant')
  const rows = new Map()
  for (const row of runs) {
    validateRun(row,'results')
    need(variants.includes(row.variant) && !rows.has(row.variant),'Unknown or duplicate run variant')
    need(object(row.results) && Object.keys(row.results).length <= 128 && Object.keys(row.results).every(label),
      'Use up to 128 named results per run')
    need(Object.values(row.results).every(value => outcomes.includes(value)),
      'Each named outcome must be pass, assertion, error or blocked')
    rows.set(row.variant,row)
  }
  return {variants,checks,rows}
}

function evaluate(data) {
  const {variants,checks,rows} = validate(data)
  const reference = rows.get('baseline') ?? variants.map(v => rows.get(v)).find(Boolean)
  const causes = {}, issues = []
  let totalIssues = 0
  function flag(cause,variant,check) {
    causes[cause] = (causes[cause] ?? 0) + 1
    if (++totalIssues <= 100) issues.push({cause,variant,...(check ? {check} : {})})
  }

  // A lone fault may be identical to baseline. An exact restoration may equal clean.
  const revisions = new Map(), usable = new Set()
  for (const variant of variants) {
    const row = rows.get(variant)
    if (!row) {
      flag('missing-run',variant)
      continue
    }
    const before = totalIssues
    if (row.suite !== reference.suite) flag('suite-changed',variant)
    if (row.environment !== reference.environment) flag('environment-changed',variant)
    for (const check of checks) if (!Object.hasOwn(row.results,check)) flag('missing-check',variant,check)
    for (const check of Object.keys(row.results).sort()) if (!checks.includes(check)) flag('unexpected-check',variant,check)
    const prior = revisions.get(row.revision)
    const restoration = variant === 'candidate' && prior === 'clean'
    const replay = data.faults.length === 1 && variant === data.faults[0].id && prior === 'baseline'
    if (prior && !restoration && !replay) flag('revision-reused',variant)
    else revisions.set(row.revision,variant)
    if (totalIssues === before) usable.add(variant)
  }

  function observed(variant,check) {
    const result = rows.get(variant)?.results[check]
    if (result === 'error' || result === 'blocked') {
      flag(result,variant,check)
      return null
    }
    return usable.has(variant) ? result : null
  }
  const faults = data.faults.map(({id,check}) => {
    let discriminated = true
    for (const variant of variants.slice(0,-1)) {
      const actual = observed(variant,check)
      const red = variant === 'baseline' || variant === id
      if (actual === (red ? 'assertion' : 'pass')) continue
      discriminated = false
      if (actual === null) continue
      if (red) flag(variant === 'baseline' ? 'baseline-pass' : 'missed-fault',variant,check)
      else flag(variant === 'clean' ? 'clean-assertion' : 'cross-assertion',variant,check)
    }
    const actual = observed('candidate',check)
    if (actual === 'assertion') flag('candidate-assertion','candidate',check)
    return {id,check,discriminated,candidatePassed:actual === null ? null : actual === 'pass'}
  })
  let guardsPassed = 0
  for (const check of data.guards) {
    let passed = true
    for (const variant of variants) {
      const actual = observed(variant,check)
      if (actual === 'assertion') flag('guard-assertion',variant,check)
      if (actual !== 'pass') passed = false
    }
    if (passed) guardsPassed++
  }
  const summary = {
    faults:faults.length, discriminated:faults.filter(f => f.discriminated).length,
    witnessed:faults.filter(f => f.discriminated && f.candidatePassed).length,
    guards:data.guards.length, guardsPassed
  }
  return {
    decision:totalIssues ? 'review' : 'pass', summary, faults, causes, issues, totalIssues,
    truncated:totalIssues > issues.length,
    limits:['Checks supplied outcomes only. Verify the run logs, fault isolation and fingerprints independently.']
  }
}

export function readObservations(file, maxDepth = 4, canonicalNumbers = false) {
  const stat = lstatSync(file)
  need(stat.isFile() && stat.nlink === 1 && stat.size <= 1024 * 1024,'Use a regular unlinked file up to 1 MiB')
  const raw = readFileSync(file)
  need(raw.length === stat.size,'Input changed while reading')
  return {data:parse(raw,maxDepth,canonicalNumbers),source_sha256:digest(raw)}
}

export function witness(file,...extra) {
  need(typeof file === 'string' && file.length && !extra.length,'Usage: witness MATRIX.json')
  const {data,source_sha256} = readObservations(file)
  return {...evaluate(data),source_sha256}
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const result = witness(...process.argv.slice(2))
    console.log(JSON.stringify(result))
    if (result.decision === 'review') process.exitCode = 2
  } catch (error) {
    const reason = error.code ? 'Cannot read the supplied witness matrix' : error.message
    console.log(JSON.stringify({decision:'review',summary:null,reason}))
    process.exitCode = 2
  }
}
