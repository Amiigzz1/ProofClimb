import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {capture,generate} from '../skills/proofclimb/scripts/continuity.mjs'
import {desks} from '../examples/continuity/desks.mjs'
import {digest} from '../skills/proofclimb/scripts/progress.mjs'

const policy=()=>JSON.parse(readFileSync(new URL('../examples/continuity/transfer.json',import.meta.url)))
function extended() {
  const p=policy()
  const {maxPaths,maxActions}=p.explore
  p.explore.extend={maxPaths,maxActions}
  p.explore.maxPaths=512
  p.explore.maxActions=32768
  p.explore.motifs=[{id:'desk',setup:['open'],cycle:['stamp','stamp'],reset:['resume'],
    handoff:['move'],undo:['settle'],readers:['west','east'],delays:['pause','resume'],finish:['settle']}]
  return p
}

test('extension keeps all prior paths in order and binds every named workflow to a real group',()=>{
  const original=generate(policy()),p=extended()
  const next=generate(p)
  assert.deepEqual(next.paths.slice(0,original.paths.length),original.paths)
  assert.equal(next.selection.carriedPaths,original.paths.length)
  assert.deepEqual(next,generate(p))
  const groups=next.selection.workflows[0].probes
  const group=method=>next.paths.find(x=>x.lane==='resume' && x.fixture===groups.find(r=>r.method===method).fixture)
  for(const {fixture} of groups)assert.equal(next.paths.filter(p=>p.fixture===fixture).length,4)
  assert.deepEqual(group('reverse-payment').prefix,['open','stamp','stamp','settle','move'])
  assert.deepEqual(group('reverse-payment').steps,['settle','west','east'])
  assert.deepEqual(group('past-boundary').prefix,['open','stamp','stamp','pause','pause'])
  assert.deepEqual(group('twice').steps,['stamp','stamp','settle','west','east'])
  assert.deepEqual(group('partial').prefix,['open','stamp'])
  assert.deepEqual(group('split-owner').prefix,['open','stamp','move'])
  assert.equal(groups.filter(r=>r.method==='accumulate').length,4)
  const meta={actor:'demo',execution:'first',revision:digest(1),environment:digest(2),suite:digest(3)}
  const collect=spec=>capture(spec,meta,desks('old'),desks('new'))
  const a=collect(policy()),b=collect(p)
  for(const [id,rows] of Object.entries(a.rows))assert.deepEqual(rows,b.rows[id])
  for(const [id,sha]of Object.entries(a.fixtures))assert.equal(sha,b.fixtures[id])
  assert.notEqual(a.plan,b.plan)
})

test('a limited diagnostic plan exposes omitted workflows while extension rejects silent losses',()=>{
  const p=extended()
  Object.assign(p.explore,p.explore.extend)
  assert.throws(()=>generate(p),/Budget/)
  delete p.explore.extend
  p.explore.retain=false
  p.explore.maxPaths=16
  const plan=generate(p)
  assert(plan.selection.workflows[0].probes.some(q=>q.fixture===null))
  const control=policy()
  assert.equal(generate(control).selection.workflows,undefined)
})

test('reject malformed workflows, unsupported actions and shrinking an existing ceiling',()=>{
  for (const edit of [
    x=>x.motifs=[],x=>x.motifs.push({...x.motifs[0]}),x=>x.motifs[0].cycle=[],
    x=>x.motifs[0].handoff=['missing'],x=>x.motifs[0].delays=['pause','pause'],
    x=>x.motifs[0].steps=[],x=>x.motifs[0].cycle=Array(9).fill('stamp'),
    x=>delete x.motifs,x=>x.extend.maxPaths=513,x=>x.extend.maxActions=0,x=>x.extend.extra=0
  ]){
    const p=extended()
    edit(p.explore)
    assert.throws(()=>generate(p))
  }
})
