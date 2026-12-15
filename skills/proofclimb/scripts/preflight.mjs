// Inspect a recorded program outcome per variant before any candidate exists.
import { pathToFileURL } from 'node:url'
import { need } from './progress.mjs'
import { label, outcomes, readObservations, shape, validateRun } from './witness.mjs'

function validate(data) {
  shape(data,['schema_version','runs'],'preflight')
  need(data.schema_version === '1','Use preflight schema version "1"')
  need(Array.isArray(data.runs) && data.runs.length <= 66,'Supply at most 66 run variants')
  const rows = new Map()
  for (const row of data.runs) {
    validateRun(row,'result')
    need(label(row.variant) && row.variant !== 'candidate','Use a lowercase variant name other than candidate')
    need(!rows.has(row.variant),'Duplicate run variant')
    need(outcomes.includes(row.result),'Use pass, assertion, error or blocked for the program result')
    rows.set(row.variant,row)
  }
  const faults = [...rows.keys()].filter(v => v !== 'baseline' && v !== 'clean').sort()
  need(faults.length <= 64,'Supply at most 64 isolated fault variants')
  return {rows,faults}
}

function evaluate(data) {
  const {rows,faults} = validate(data)
  const reference = rows.get('baseline') ?? rows.get('clean') ?? rows.get(faults[0])
  const revisions = new Map(), causes = {}, issues = []
  let totalIssues = 0
  function flag(cause,variant) {
    causes[cause] = (causes[cause] ?? 0) + 1
    if (++totalIssues <= 100) issues.push({cause,variant})
  }

  for (const variant of ['baseline','clean',...faults]) {
    const row = rows.get(variant)
    if (!row) {
      flag('missing-run',variant)
      continue
    }
    if (row.suite !== reference.suite) flag('suite-changed',variant)
    if (row.environment !== reference.environment) flag('environment-changed',variant)
    const prior = revisions.get(row.revision)
    const replay = faults.length === 1 && variant === faults[0] && prior === 'baseline'
    if (prior && !replay) flag('revision-reused',variant)
    else revisions.set(row.revision,variant)

    if (row.result === 'error' || row.result === 'blocked') flag(row.result,variant)
    else if (variant === 'clean') {
      if (row.result !== 'pass') flag('clean-assertion',variant)
    } else if (row.result !== 'assertion') {
      flag(variant === 'baseline' ? 'baseline-pass' : 'missed-fault',variant)
    }
  }
  const summary = {
    clean:rows.get('clean')?.result ?? null, baseline:rows.get('baseline')?.result ?? null,
    isolation:faults.length ? 'supplied' : 'missing', faultVariants:faults.length
  }
  return {
    decision:totalIssues ? 'review' : 'ready', summary, causes, issues, totalIssues,
    truncated:totalIssues > issues.length,
    limits:[
      'Only supplied program outcomes were compared. Verify execution, failure reasons, fingerprints and fault isolation separately.',
      'A program assertion does not identify the failing check or establish independent coverage. No candidate was evaluated.',
      ...(!faults.length ? ['No isolated fault results were supplied. Only the two controls can be compared.'] : [])
    ]
  }
}

export function preflight(file,...extra) {
  need(typeof file === 'string' && file.length && !extra.length,'Usage: preflight BEFORE.json')
  const {data,source_sha256} = readObservations(file)
  return {...evaluate(data),source_sha256}
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const result = preflight(...process.argv.slice(2))
    console.log(JSON.stringify(result))
    if (result.decision === 'review') process.exitCode = 2
  } catch (error) {
    const reason = error.code ? 'Cannot read the supplied preflight file' : error.message
    console.log(JSON.stringify({decision:'review',summary:null,reason}))
    process.exitCode = 2
  }
}
