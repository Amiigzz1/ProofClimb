#!/usr/bin/env node
// Assemble a local snapshot without opening code, linked paths, raw evidence or project configuration.
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { dashboardView } from './dashboard-view.mjs'

const task = 'id kind state accept after writes reasons risk tools tests recovery'
const missionTask = 'phase priority action check rollback observed checkpoint matched checksRequired historical'.split(' ')
const finding = 'id kind source target field location path type reason reasons task message state status title label summary file action claim reviewers values sources'
const schema = {
  graph: ['focus revision incomplete warnings', { nodes: 'id kind label', edges: 'from to kind line', rules: 'id kind location fields status' }],
  rules: ['decision revision unlocated', { rules: 'id kind location fields status comparison evidence' }],
  relationships: ['decision covered required outstanding questions', { gaps: 'transition phase actor surface layer reason' }],
  runtime: ['decision revision warnings matched unobserved', { observed: finding, unexpected: finding }],
  board: ['complete', { tasks: task }],
  team: ['decision revision objective missing required', { agents: 'id role state task brief', conflicts: finding, open: finding }],
  adapt: ['decision affected changed', { leads: finding, priorities: 'id risk tools checks costUnits estimatedMinutes estimatedTokens recovery' }],
  report: ['objective decision phase kept keptRevision currentRevision reasons', {
    claims: 'check role layer before after baselineFiles keptFiles', changes: 'file change', tasks: task
  }],
  lab: ['decision seed scenarios transitions differenceCount failureCount', { differences: finding, failures: finding }],
  history: ['', { rounds: 'id decision revision reasons recovery' }],
  memory: ['', { stale: finding, fresh: finding }],
  benchmark: ['passed total', {}]
}
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const scalar = v => ['string', 'boolean', 'number'].includes(typeof v) || v === null
function pick(row, names) {
  const item = {}
  for (const key of names.split(' ').filter(Boolean)) {
    const v = row[key]
    if (scalar(v)) item[key] = v
    if (Array.isArray(v)) item[key] = v.filter(scalar)
  }
  return item
}
function rows(data, name, fields) {
  if (data[name] === undefined) return undefined
  if (!Array.isArray(data[name])) throw new Error('Expected a list for ' + name)
  return data[name].map(item => {
    if (record(item)) return pick(item, fields)
    if (scalar(item) && item !== null) return { label: item }
    throw new Error('Invalid entry in ' + name)
  })
}

function select(data) {
  const result = {}
  for (const [name, [keys, tables]] of Object.entries(schema)) {
    const source = data[name]
    if (source === undefined) continue
    if (!record(source)) throw new Error('Expected an object in ' + name + '.json')
    const item = result[name] = pick(source, keys + ' reason')
    for (const [table, fields] of Object.entries(tables)) {
      if (source[table] !== undefined) item[table] = rows(source, table, fields)
    }
    if (name === 'board' && typeof source.status === 'string') {
      // Only the task's public summary and relative references belong on this snapshot.
      Object.assign(item, pick(source, 'status objective active next revision changed sourceChecked'))
      if (source.phases) item.phases = rows(source, 'phases', 'id title')
      item.tasks?.forEach((task, i) => {
        const row = source.tasks[i]
        for (const key of missionTask) if (scalar(row[key])) task[key] = row[key]
        if (Array.isArray(row.risks)) task.risks = row.risks.filter(v => typeof v === 'string')
        for (const k of ['layers','reviewers']) if (Array.isArray(row[k]))
          task[k] = row[k].filter(v => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(v))
        if (Array.isArray(row.evidence))
          task.evidence = row.evidence.filter(path => typeof path === 'string' && !/[\\:\x00-\x1f]/.test(path) &&
            path.split('/').every(part => part && part !== '.' && part !== '..'))
      })
    }
    if (name === 'benchmark' && record(source.metrics)) {
      item.metrics = Object.fromEntries(Object.entries(source.metrics).filter(([, v]) => scalar(v)))
    }
    if (name === 'lab' && record(source.mutations)) {
      item.mutations = { ...pick(source.mutations, 'killed survived invalid score'), results: rows(source.mutations, 'results', finding) }
    }
    if (name === 'lab' && record(source.counterexample)) item.counterexample = pick(source.counterexample, finding)
  }
  if (record(data.report?.coverage) && !result.relationships)
    result.relationships = pick(data.report.coverage, 'covered required')
  if (record(data.report?.lab) && !result.lab) {
    const lab = data.report.lab
    result.lab = { ...pick(lab,'decision seed scenarios transitions failureCount'), mutations:pick(lab,'killed survived skipped') }
  }
  if (!Object.keys(result).length) throw new Error('No dashboard snapshots in RUN')
  return result
}

export function readDashboard(root, overrides = {}) {
  if (!lstatSync(root).isDirectory()) throw new Error('Expected a regular directory')
  const data = {}
  for (const name of Object.keys(schema)) {
    if (Object.hasOwn(overrides, name)) {
      // A current projection replaces its display cache, even after an interrupted refresh.
      data[name] = overrides[name]
      continue
    }
    const file = join(root, name + '.json')
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (!stat) continue
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 8 * 1024 * 1024)
      throw new Error('Use an unlinked snapshot up to 8 MiB for ' + name + '.json')
    try { data[name] = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) }
    catch { throw new Error('Invalid JSON in ' + name + '.json') }
  }
  return select(data)
}

export function htmlDashboard(data, arabic = false) {
  const snapshot = JSON.stringify(select(data)).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026')
  const style = readFileSync(new URL('./dashboard.css', import.meta.url), 'utf8')
  const script = '(' + dashboardView.toString() + ')()'
  const hash = s => "'sha256-" + createHash('sha256').update(s.replace(/\r\n?/g, '\n')).digest('base64') + "'"
  return [
    '<!doctype html>',
    arabic ? '<html lang="ar" dir="rtl">' : '<html lang="en" dir="ltr">',
    '<head><meta charset="utf-8">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; base-uri \'none\'; form-action \'none\'; script-src ' +
      hash(script) + '; style-src ' + hash(style) + '">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>ProofClimb · ' + (arabic ? 'لوحة المشروع' : 'Project dashboard') + '</title>',
    '<style>' + style + '</style></head><body>',
    '<main id="app"></main><noscript>' + (arabic ? 'شغّل JavaScript محليًا لعرض اللوحة.' : 'Enable local JavaScript to view the dashboard.') + '</noscript>',
    '<script type="application/json" id="snapshot">' + snapshot + '</script>',
    '<script>' + script + '</script></body></html>'
  ].join('\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [root, flag] = process.argv.slice(2)
    if (!root || process.argv.length > 4 || flag !== undefined && flag !== '--ar')
      throw new Error('Usage: node dashboard.mjs RUN [--ar]')
    console.log(htmlDashboard(readDashboard(root), flag === '--ar'))
  } catch (err) {
    console.error(err.message)
    process.exitCode = 2
  }
}
