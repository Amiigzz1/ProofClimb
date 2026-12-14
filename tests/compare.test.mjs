import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { compare } from '../skills/proofclimb/scripts/compare.mjs'

function sample(count = 2, repeats = 2) {
  const definition = {version:'1',unit:'fraction',direction:'higher_is_better',aggregation:'mean'}
  const observations = []
  for (let i = 0; i < count; i++) {
    for (let attempt = 1; attempt <= repeats; attempt++) {
      for (const arm of ['without_skill','with_skill']) {
        const matched = arm === 'with_skill'
        observations.push({
          case_id:'move-' + i, attempt, arm,
          custom_metrics:{field_match:matched ? (i ? 0.4 : attempt === 1 ? 1 : 0.5) : 0.5,
            wasted_fraction:matched ? (i ? 0.6 : 0.1) : (i ? 0.6 : 0.8)}
        })
      }
    }
  }
  return {
    schema_version:'1',
    evaluation:{dataset_id:'loan', dataset_version:'1.0', skill_id:'test', skill_version:'revision-1',
      agent:'example', agent_version:'2', model:'fixture', environment:'offline'},
    provenance:{producer:'local fixture', run_id:'sample-01', created_at:'2026-01-01T00:00:00+01:00'},
    metric_definitions:{field_match:definition,wasted_fraction:{...definition,direction:'lower_is_better'}},
    observations
  }
}

function runner(t) {
  const folder = mkdtempSync(join(tmpdir(),'paired metrics '))
  t.after(() => rmSync(folder,{recursive:true,force:true}))
  const file = join(folder,'metrics.json')
  return (input,...args) => {
    writeFileSync(file,Buffer.isBuffer(input) || typeof input === 'string' ? input : JSON.stringify(input))
    return compare(file,...args)
  }
}

test('compare pairs by case, arm and attempt despite input order, distinguishing directions and ties', t => {
  const run = runner(t)
  const data = sample()
  data.observations.reverse()
  const result = run(data)
  assert.equal(result.decision,'compared')
  assert.equal(result.evidence,'exploratory')
  assert.equal(result.formalTier3,false)
  assert.equal(result.source_sha256,createHash('sha256').update(JSON.stringify(data)).digest('hex'))
  const [first,second] = result.cases
  assert.equal(first.case_id,'move-0')
  assert.deepEqual({...first.metrics.field_match},{
    direction:'higher_is_better',with_skill:0.75,without_skill:0.5,delta:0.25,improvement:0.25,
    outcome:'win',wins:1,ties:1,losses:0
  })
  assert.equal(first.metrics.wasted_fraction.delta,-0.7)
  assert.equal(first.metrics.wasted_fraction.improvement,0.7)
  assert.equal(second.metrics.wasted_fraction.outcome,'tie')
  assert.equal(second.metrics.field_match.losses,2)
  assert.equal(result.summary.field_match.delta,0.075)
  assert.equal(result.summary.field_match.wins,1)
  assert.equal(result.summary.field_match.losses,1)
  assert.equal(result.summary.wasted_fraction.improvement,0.35)
  assert.equal(result.summary.wasted_fraction.ties,1)
})

test('incomplete evidence suppresses the whole summary and every affected comparison', t => {
  const run = runner(t)
  const input = sample()
  input.observations[0].custom_metrics.field_match = null
  delete input.observations[1].custom_metrics.field_match
  let result = run(input)
  assert.equal(result.decision,'review')
  assert.equal(result.evidence,'incomplete')
  assert.equal(result.summary,null)
  assert.equal(result.totalGaps,2)
  assert.equal(result.cases[0].metrics.field_match,undefined)
  assert.equal(result.cases[0].metrics.wasted_fraction.outcome,'win')
  input.observations.pop()
  result = run(input)
  assert.ok(result.gaps.some(g => g.reason === 'Missing arm' && g.arm === 'with_skill'))
  assert.equal(result.cases[1].paired,1)
  assert.equal(Object.keys(result.cases[1].metrics).length,0)
  assert.equal(result.summary,null)
})

test('a missing attempt or unequal case sizes never yield a pooled result', t => {
  const run = runner(t)
  const data = sample()
  data.observations.splice(-2)
  const unequal = run(data)
  assert.equal(unequal.summary,null)
  assert.ok(unequal.gaps.some(g => g.reason.includes('Unequal')))
  assert.equal(unequal.cases[1].metrics.field_match.outcome,'loss')
  data.observations.at(-1).attempt = 3
  data.observations.at(-2).attempt = 3
  const skipped = run(data)
  assert.equal(skipped.summary,null)
  assert.ok(skipped.gaps.some(g => g.reason.includes('numbering')))
  assert.equal(Object.keys(skipped.cases[1].metrics).length,0)
})

test('zero, ties after cancellation and lower-is-better losses count even for one attempt', t => {
  const run = runner(t)
  const data = sample(1)
  data.observations.forEach((o,i) => {
    o.custom_metrics.field_match = [0.1,0.3,0.2,0][i]
    o.custom_metrics.wasted_fraction = [0,0,0,1][i]
  })
  const result = run(data)
  assert.equal(result.summary.field_match.outcome,'tie')
  assert.equal(result.summary.wasted_fraction.improvement,-0.5)
  assert.equal(result.summary.wasted_fraction.outcome,'loss')
  data.observations.splice(2)
  assert.equal(run(data).summary.wasted_fraction.ties,1)
})

test('large repeated datasets remain external and cannot certify a formal tier', t => {
  const run = runner(t)
  const result = run(sample(10,2))
  assert.equal(result.evidence,'descriptive')
  assert.equal(result.formalTier3,false)
  assert.equal(result.observations,40)
  assert.ok(result.limits.some(line => line.includes('judge')))
  const hundreds = sample(200,1)
  hundreds.observations = hundreds.observations.filter(row => row.arm === 'with_skill')
  const partial = run(hundreds)
  assert.equal(partial.gaps.length,100)
  assert.equal(partial.truncated,true)
  assert.equal(partial.totalGaps,200)
})

test('rejects bad identities, ambiguous names, duplicate case slots, time and schema drift', t => {
  const run = runner(t)
  for (const change of [
    d => { d.evaluation.agent = ' ' },
    d => { d.evaluation.skill_version = 'version ' },
    d => { d.evaluation.model = 'unknown' },
    d => { d.provenance.run_id = 'one\ntwo' },
    d => { d.provenance.created_at = '2026-02-29T00:00:00Z' },
    d => { d.provenance.created_at = '2026-01-01T00:00:00' },
    d => { d.schema_version = 1 },
    d => { d.extra = true },
    d => { d.metric_definitions.accuracy = d.metric_definitions.field_match },
    d => { d.metric_definitions['Field-match'] = d.metric_definitions.field_match },
    d => { d.metric_definitions.field_match.direction = 'up' },
    d => { d.metric_definitions.field_match.aggregation = 'sum' },
    d => { d.observations[0].custom_metrics.other = 0 },
    d => { d.observations[0].attempt = 0 },
    d => { d.observations[0].attempt = 1.5 },
    d => { d.observations[0].arm = 'other' },
    d => { d.observations[0].case_id = 'Move-0' },
    d => { d.observations[0].case_id = 'COM1.log' },
    d => { d.observations[0].case_id = '../outside' },
    d => { d.observations.push(d.observations[0]) },
    d => { d.observations = [] }
  ]) {
    const data = sample()
    change(data)
    assert.throws(() => run(data),undefined,String(change))
  }
  assert.throws(() => run(sample(501,1)),/1000/)
})

test('rejects malformed metrics without printing untrusted raw values', t => {
  const run = runner(t)
  const data = sample()
  const serialized = JSON.stringify(data)
  for (const value of [true,'1',{},[],1.001,-0.0001]) {
    data.observations[0].custom_metrics.field_match = value
    assert.throws(() => run(data),/Scores/)
  }
  assert.throws(() => run(serialized.replace('"attempt":1','"attempt":1.0')),/Attempt/)
  assert.throws(() => run(serialized.replace('"attempt":1','"attempt":1,"\\u0061ttempt":1')),/Duplicate/)
  assert.throws(() => run(serialized.replace('"field_match":0.5','"field_match":1e999')),/Unrepresentable/)
  assert.throws(() => run('{"do-not-echo": bad }'),e => !e.message.includes('do-not-echo'))
  assert.throws(() => run(Buffer.from([255,0])),/UTF-8/)
  assert.throws(() => run('['.repeat(13)+']'.repeat(13)),/nest/)
  assert.throws(() => run('a'.repeat(4*1024*1024+1)),/4 MiB/)
  assert.throws(() => run(data,'second file'),/Usage/)
})

test('the direct and hc interfaces reject partial input with a readable review result', t => {
  const folder = mkdtempSync(join(tmpdir(),'compare cli '))
  t.after(() => rmSync(folder,{recursive:true,force:true}))
  const file = join(folder,'input.json')
  const data = sample()
  for (const args of [['compare.mjs'],['hc.mjs','compare']]) {
    const script = fileURLToPath(new URL('../skills/proofclimb/scripts/' + args[0],import.meta.url))
    for (const [text,code] of [[JSON.stringify(data),0],['{}',2],
      [JSON.stringify({...data,observations:data.observations.slice(1)}),2]]) {
      writeFileSync(file,text)
      const run = spawnSync(process.execPath,[script,...args.slice(1),file],{encoding:'utf8'})
      assert.equal(run.status,code,run.stderr + run.stdout)
      assert.equal(JSON.parse(run.stdout).decision,code ? 'review' : 'compared')
    }
  }
})
