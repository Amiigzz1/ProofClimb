import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

test('complete study observes a bad fix, verifies restoration and keeps only the corrected transfer',()=>{
  const demo=fileURLToPath(new URL('../examples/study/demo.mjs',import.meta.url))
  const r=spawnSync(process.execPath,[demo,'--json','--ar'],{encoding:'utf8',maxBuffer:4*1024*1024})
  assert.equal(r.status,0,r.stderr)
  const study=JSON.parse(r.stdout)
  assert.deepEqual(study.history.rounds.map(x=>x.decision),['baseline','reject','keep'])
  assert.equal(study.report.decision,'complete')
  assert.equal(study.report.keptRevision,study.report.currentRevision)
  assert.deepEqual(study.report.claims.map(c=>[c.before,c.after]),[[false,true],[true,true],[true,true]])
  assert.equal(study.runtime.decision,'covered')
  assert.equal(study.runtime.revision,study.graph.revision)
  assert.equal(study.memory.decision,'current')
  assert.equal(study.lab.mutations.killed,2)
  assert.equal(study.lab.decision,'pass')
  assert.ok(study.lab.transitions>study.lab.scenarios)
  assert.equal(study.team.decision,'pending')
  assert.equal(study.benchmark.decision,'pass')
})
