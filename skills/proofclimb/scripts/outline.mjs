// Turn likely consumers and the nearest project tools into an editable starting plan.
import { inventory } from './tools.mjs'
import { research } from './research.mjs'
import { links } from './links.mjs'

export const draftDecision = 'Replace this draft with the observed failure, desired result, exact write set and relevant controls.'

function closest(file, workspaces) {
  const candidates = workspaces.filter(w => w.directory === '.' || file.startsWith(w.directory + '/'))
  const level = w => w.directory === '.' ? 0 : w.directory.split('/').length
  const depth = Math.max(...candidates.map(level))
  return candidates.filter(w => level(w) === depth)
}

export function outline(root, file, fields = []) {
  const project = inventory(root)
  const graph = research('impact', root, file)
  const focus = graph.target
  const related = links(root, focus, fields)
  const workspaces = closest(focus, project.workspaces)
  const paths = type => graph.dependents.filter(row => row.kind === type).map(row => row.file)
  const consumers = paths('use')
  const tests = [...new Set([...paths('test'), ...related.tests])]
  const warnings = new Set([...project.warnings, ...graph.warnings])
  if (related.fields.length) for (const warning of related.warnings) warnings.add(warning)
  if (!workspaces.length) warnings.add('No nearby manifest found. Inspect guidance and CI for the owning workspace.')
  for (const w of workspaces) if (w.warning) warnings.add(w.warning)
  if (!tests.length) warnings.add('No related test found. Search by behavior and build a reproduction if needed.')
  if (!consumers.length) warnings.add('No importing caller found. Check runtime registration, entry points and data consumers.')
  const tasks = [
    { id: 'owner', kind: 'discover', accept: 'Trace the requested behavior to its deciding rule. Confirm or replace ' + focus + ' as the owner.' },
    { id: 'baseline', kind: 'discover', accept: 'Record the original outcome and an unchanged control on the same revision. Attach the baseline trace.' }
  ]
  const after = ['owner', 'baseline']
  if (consumers.length) {
    after.push('callers')
    tasks.push({ id: 'callers', kind: 'discover',
      accept: 'Account for each of the ' + consumers.length + ' candidate callers. Trace distinct decisions and record exclusions.' })
  }
  if (related.fields.length) {
    after.push('relationships')
    tasks.push({ id: 'relationships', kind: 'discover',
      accept: 'Review shared fields and disconnected consumers with links. Trace writers, histories and effects. Check coverage before recommending changes.' })
  }
  tasks.push({ id: 'change', kind: 'implement', after, writes: [focus],
    accept: 'Implement the agreed behavior at the confirmed owner and preserve the control.',
    decisions: [draftDecision] })
  tasks.push({ id: 'outcome', kind: 'verify', after: ['change'],
    accept: 'Repeat the baseline scenario and control. Inspect the final observable effect on the candidate revision.' })
  if (tests.length) {
    // Keep large suites together by workspace. All matching paths remain in the report.
    const suites = new Map()
    for (const path of tests) {
      const dir = closest(path, project.workspaces)[0]?.directory ?? '.'
      if (!suites.has(dir)) suites.set(dir, [])
      suites.get(dir).push(path)
    }
    for (const [directory, paths] of suites) {
      tasks.push({ id: 'tests-' + tasks.length, kind: 'verify', after: ['change'],
        accept: 'Check affected tests in ' + directory + ' including ' + paths[0] + '. Confirm the assertions cover the changed behavior.' })
    }
  }
  return { focus, workspaces, tools: project.tools, guidance: project.guidance, ci: project.ci,
    consumers, tests, sharedFields: related.fields, dataConsumers: related.consumers,
    incomplete: warnings.size > 0, warnings: [...warnings], limitations: [...graph.limitations, ...related.limitations],
    draft: { tasks }, next: 'Inspect the source and omitted paths. Adapt draft to the request before using it as tasks.json.' }
}
