// Descriptive pairing of supplied custom measurements. No grader, agent or service is invoked.
import { lstatSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { digest, need } from './progress.mjs'

const identity = ['dataset_id','dataset_version','skill_id','skill_version','agent','agent_version','model','environment']
const provenance = ['producer','run_id','created_at']
const arms = ['with_skill','without_skill']
const reserved = new Set([
  'accuracy','behavior_check','correctness','discoverability','effectiveness','efficiency','goal_accuracy',
  'security','skill_execution','skill_efficiency','overall','details','custom_details','custom_metrics',
  'entry_id','error','evaluation_errors','evaluation_status','has_skill','judge_contract','metric_set',
  'metric_set_version','metrics','score_policy','trajectory_detail','trajectory_source','constructor','prototype'
])
const object = item => item !== null && typeof item === 'object' && !Array.isArray(item)
const validLabel = x => typeof x === 'string' && x.length > 0 && x.length <= 256 && x === x.trim() &&
  !/[\p{C}\p{Zl}\p{Zp}]|[^\S ]/u.test(x) && /[\p{L}\p{N}]/u.test(x) &&
  !/^(?:unknown|n\/a|none|tbd|todo|null|unspecified)$/i.test(x)
const validScore = x => Number.isFinite(x) && x >= 0 && x <= 1

function shape(value, fields, section) {
  need(object(value) && Object.keys(value).length === fields.length &&
    fields.every(key => Object.hasOwn(value, key)), 'Missing or unexpected field in ' + section)
}

function timestamp(value) {
  const parts = /^(\d{4})-(\d\d)-(\d\d)T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value)
  if (!parts || parts[1] === '0000' || !Number.isFinite(Date.parse(value))) return false
  const day = value.slice(0,10)
  return new Date(day + 'T00:00:00Z').toISOString().startsWith(day)
}

// Inspect the JSON lexemes too. Ordinary parsing would erase duplicate keys and turn 1.0 into an integer.
function parse(raw) {
  let data, input
  try {
    input = new TextDecoder('utf-8', {fatal:true,ignoreBOM:true}).decode(raw)
    data = JSON.parse(input)
  } catch {
    throw new Error('Expected UTF-8 metrics JSON')
  }
  const stack = []
  let attempt = false
  const tokens = /"(?:[^"\\]|\\.)*"\s*:?|[{}\[\]]|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/gu
  for (const [token] of input.matchAll(tokens)) {
    if (attempt) need(/^[1-9]\d*$/.test(token), 'Attempt must be a positive integer')
    attempt = false
    if (token === '{' || token === '[') stack.push(new Set())
    else if (token === '}' || token === ']') stack.pop()
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0,-1))
      need(!stack.at(-1).has(key), 'Duplicate JSON key')
      stack.at(-1).add(key)
      attempt = key === 'attempt' && stack.length === 3
    } else if (!token.startsWith('"')) {
      const n = Number(token)
      need(Number.isFinite(n) && (n !== 0 || !/[1-9]/.test(token.split(/[eE]/)[0])), 'Unrepresentable number')
    }
    need(stack.length <= 12, 'Too many nested objects in metrics')
  }
  return data
}

function validate(data) {
  shape(data,['schema_version','evaluation','provenance','metric_definitions','observations'],'input')
  need(data.schema_version === '1', 'Use external custom metric input schema version "1"')
  shape(data.evaluation,identity,'evaluation')
  shape(data.provenance,provenance,'provenance')
  need([...Object.values(data.evaluation),...Object.values(data.provenance)].every(validLabel),
    'Provide named evaluation and provenance fields')
  need(timestamp(data.provenance.created_at), 'Use a valid timestamp with seconds and a timezone')
  const definitions = data.metric_definitions
  need(object(definitions), 'Expected metric definitions')
  const names = Object.keys(definitions).sort()
  need(names.length > 0 && names.length <= 128, 'Define 1 to 128 metrics')
  const seen = new Set()
  for (const name of names) {
    const canonical = name.toLowerCase().replace(/[_.-]+/g,'_')
    need(/^[A-Za-z][A-Za-z0-9._-]{0,255}$/.test(name) && !reserved.has(canonical) &&
      !seen.has(canonical) && !/(?:password|credential|api_?key|private_?key)/.test(canonical),
    'Use distinct, non-reserved custom metric identifiers')
    seen.add(canonical)
    const def = definitions[name]
    shape(def,['version','unit','direction','aggregation'],'metric definition')
    need(validLabel(def.version) && validLabel(def.unit) && def.aggregation === 'mean' &&
      ['higher_is_better','lower_is_better'].includes(def.direction), 'Invalid metric definition')
  }
  return names
}

function pair(observations, definitions) {
  need(Array.isArray(observations) && observations.length > 0 && observations.length <= 1000,
    'Provide 1 to 1000 observations')
  const cases = new Map(), spelling = new Map()
  for (const row of observations) {
    shape(row,['case_id','attempt','arm','custom_metrics'],'observation')
    const {case_id:key,attempt,arm,custom_metrics:scores} = row
    need(typeof key === 'string' && /^[A-Za-z0-9][\w.-]{0,127}$/.test(key) &&
      !key.endsWith('.') && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(key),'Invalid case ID')
    const lower = key.toLowerCase()
    need(!spelling.has(lower) || spelling.get(lower) === key, 'Ambiguous case IDs')
    spelling.set(lower,key)
    need(arms.includes(arm) && Number.isInteger(attempt) && attempt >= 1 && attempt <= 1000,
      'Invalid arm or attempt number')
    need(object(scores) && Object.keys(scores).length, 'Expected named custom metrics')
    for (const [name,score] of Object.entries(scores)) {
      need(Object.hasOwn(definitions,name), 'Undefined custom metric')
      need(score === null || validScore(score), 'Scores must be finite numbers from zero to one, or null')
    }
    if (!cases.has(key)) cases.set(key,new Map())
    const attempts = cases.get(key)
    if (!attempts.has(attempt)) attempts.set(attempt,new Map())
    const slot = attempts.get(attempt)
    need(!slot.has(arm), 'Duplicate case, attempt and arm')
    slot.set(arm,scores)
  }
  return cases
}

// Equal weight per attempt within a case. Each case then has equal weight in its metric.
const round = value => Math.sign(value) * Math.round(Math.abs(value) * 1e12) / 1e12 || 0
function measures(rows, direction) {
  const average = key => rows.reduce((sum,row) => sum + row[key], 0) / rows.length
  const withSkill = average('with_skill'), without = average('without_skill')
  const delta = round(withSkill - without)
  const sign = direction === 'higher_is_better' ? 1 : -1
  const improvement = sign * delta || 0
  const counts = {wins:0,ties:0,losses:0}
  for (const row of rows) {
    const gain = row.improvement ?? sign * round(row.with_skill - row.without_skill)
    counts[gain > 0 ? 'wins' : gain < 0 ? 'losses' : 'ties']++
  }
  return { direction, with_skill:round(withSkill), without_skill:round(without), delta, improvement,
    outcome:improvement > 0 ? 'win' : improvement < 0 ? 'loss' : 'tie', ...counts }
}

export function compare(file, ...extra) {
  need(typeof file === 'string' && file.length && !extra.length, 'Usage: compare METRICS.json')
  const stat = lstatSync(file)
  need(stat.isFile() && stat.nlink === 1 && stat.size <= 4 * 1024 * 1024,
    'Use a regular unlinked file up to 4 MiB')
  const raw = readFileSync(file)
  need(raw.length === stat.size,'Input changed while reading')
  const data = parse(raw)
  const names = validate(data)
  const definitions = data.metric_definitions
  const pairs = pair(data.observations, definitions)
  const cases = [], gaps = []
  let totalGaps = 0
  function gap(case_id, reason, attempt, arm, metric) {
    if (++totalGaps <= 100) gaps.push({case_id,reason,attempt,arm,metric})
  }
  const most = Math.max(...[...pairs.values()].map(row => row.size))
  for (const case_id of [...pairs.keys()].sort()) {
    const attempts = pairs.get(case_id)
    const numbers = [...attempts.keys()].sort((a,b) => a - b)
    const gapAt = numbers.findIndex((n,i) => n !== i+1)
    if (gapAt !== -1) gap(case_id,'Gap in attempt numbering',gapAt+1)
    if (numbers.length !== most) gap(case_id,'Unequal attempt counts across cases')
    let paired = 0
    for (const n of numbers) {
      const slot = attempts.get(n)
      if (slot.size === 2) paired++
      else gap(case_id,'Missing arm',n,arms.find(arm => !slot.has(arm)))
    }
    const metrics = Object.create(null)
    for (const name of names) {
      const rows = []
      for (const n of numbers) {
        const slot = attempts.get(n)
        let complete = slot.size === 2
        for (const [arm,scores] of slot) {
          if (!Object.hasOwn(scores,name) || scores[name] === null) {
            complete = false
            gap(case_id,'Missing score',n,arm,name)
          }
        }
        if (complete) rows.push({with_skill:slot.get('with_skill')[name],without_skill:slot.get('without_skill')[name]})
      }
      if (rows.length === numbers.length && gapAt === -1) metrics[name] = measures(rows, definitions[name].direction)
    }
    cases.push({ case_id, attempts:numbers.length, paired, metrics })
  }
  const summary = totalGaps ? null : Object.fromEntries(names.map(name => [
    name, measures(cases.map(row => row.metrics[name]), definitions[name].direction)
  ]))
  return {
    decision:totalGaps ? 'review' : 'compared',
    evidence:totalGaps ? 'incomplete' : cases.length < 10 || most < 2 ? 'exploratory' : 'descriptive',
    formalTier3:false, source_sha256:digest(raw), evaluation:data.evaluation, provenance:data.provenance,
    metric_definitions:definitions, observations:data.observations.length, cases, summary, gaps, totalGaps,
    truncated:totalGaps > gaps.length,
    limits:[
      'Supplied custom measurements only. No model, judge or official evaluation executed here.',
      'Check judge independence, matching conditions, failed trials and omitted cases against the run manifest.',
      'Counts in cases refer to attempts. Summary counts refer to cases. Differences are rounded to 12 decimals.',
      'Case labels alone do not prove independent samples, negative controls or reproducibility.'
    ]
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const result = compare(...process.argv.slice(2))
    console.log(JSON.stringify(result))
    if (result.decision === 'review') process.exitCode = 2
  } catch (error) {
    const reason = error.code ? 'Cannot read the supplied metrics file' : error.message
    console.log(JSON.stringify({decision:'review',formalTier3:false,summary:null,reason}))
    process.exitCode = 2
  }
}
