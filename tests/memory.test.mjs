import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { memory } from '../skills/proofclimb/scripts/memory.mjs'

function fixture(t) {
  const tmp = mkdtempSync(join(tmpdir(),'hc-stored-'))
  t.after(() => rmSync(tmp,{recursive:true,force:true}))
  const project = join(tmp,'app'), store = join(tmp,'notes')
  mkdirSync(project)
  mkdirSync(join(store,'evidence'),{recursive:true})
  const notes = ['math','display','export'].map((key,i) => {
    writeFileSync(join(project,key + '.js'),'UNIQUE_RAW_CODE_' + key)
    writeFileSync(join(store,'evidence',key),'RAW_OBSERVATION_' + key)
    return {id:key,kind:'rule',summary:'Review the ' + key + ' behavior',sources:[key + '.js'],
      evidence:['evidence/' + key],after:i === 1 ? ['math'] : []}
  })
  function save(data=notes,context='v1') {
    writeFileSync(join(store,'notes.json'),JSON.stringify({notes:data}))
    return memory('save',project,store,context)
  }
  return {project,store,notes,save,recall:(context='v1')=>memory('recall',project,store,context)}
}

test('memory keeps immutable metadata, invalidates only dependent findings and demands refreshed evidence',t=>{
  const {project,store,notes,save,recall}=fixture(t)
  assert.equal(save([...notes].reverse()).fresh.length,3)
  const first=join(store,'snapshots/1.json')
  const original=readFileSync(first,'utf8')
  assert.doesNotMatch(original,/RAW_OBSERVATION|UNIQUE_RAW_CODE/)
  writeFileSync(join(project,'math.js'),'changed')
  assert.deepEqual(recall().fresh.map(n=>n.id),['export'])
  assert.equal(recall().stale.length,2)
  assert.throws(()=>save([notes[0]]),/refresh evidence/i)
  assert.throws(()=>save([notes[1]]),/stale/)
  assert.equal(recall().version,1)
  writeFileSync(join(store,'evidence/math'),'retested')
  const updated=save([notes[0]])
  assert.equal(updated.version,2)
  assert.deepEqual(updated.stale.map(n=>n.id),['display'])
  assert.throws(()=>save([notes[1]]),/refresh evidence/i)
  writeFileSync(join(store,'evidence/display'),'retested display')
  assert.equal(save([notes[1]]).decision,'current')
  assert.equal(readFileSync(first,'utf8'),original)
  assert.equal(recall('v2').stale.length,3)
  unlinkSync(join(store,'evidence/export'))
  assert.deepEqual(recall().stale.map(n=>n.id),['export'])
  assert.equal(recall().stale[0].revalidationBasis,undefined)
  assert.equal(readdirSync(store+'/snapshots').length,3)
})

test('revalidation is scoped to the reviewed sources, context and previous snapshot',t=>{
  const {project,store,notes,save,recall}=fixture(t)
  const [math]=notes
  save()
  const source=join(project,'math.js')
  writeFileSync(source,'second revision')
  const basis=recall().stale.find(n=>n.id==='math').revalidationBasis
  assert.match(basis,/^[a-f0-9]{64}$/)
  const revalidate={basis,reason:'Replayed fixture with identical output'}
  const reviewed={...math,revalidate}
  assert.throws(()=>save([{...math,revalidate:{basis,reason:' '}}]),/reason/i)
  assert.throws(()=>save([reviewed],'v2'),/basis/i)
  writeFileSync(join(store,'evidence/math'),'unreviewed result')
  assert.throws(()=>save([reviewed]),/basis/i)
  writeFileSync(join(store,'evidence/math'),'RAW_OBSERVATION_math')
  writeFileSync(source,'third revision')
  assert.throws(()=>save([reviewed]),/basis/i)
  writeFileSync(source,'second revision')
  const result=save([reviewed])
  assert.deepEqual(result.stale.map(n=>n.id),['display'])
  assert.equal(result.version,2)
  assert.ok(readFileSync(join(store,'snapshots/2.json'),'utf8').includes(revalidate.reason))
  assert.throws(()=>save([math],'v2'),/refresh evidence/i)
  writeFileSync(source,'fourth revision')
  writeFileSync(join(store,'evidence/math'),'new observation')
  save([math])
  writeFileSync(source,'second revision')
  writeFileSync(join(store,'evidence/math'),'RAW_OBSERVATION_math')
  assert.throws(()=>save([reviewed]),/basis/i)
})

test('revalidating a parent never silently refreshes descendants in a batch',t=>{
  const {project,store,notes,save,recall}=fixture(t)
  const [math,display,output]=notes
  output.after=['display']
  save([output,display,math])
  writeFileSync(join(project,'math.js'),'new computation')
  writeFileSync(join(store,'evidence/math'),'retested computation')
  assert.throws(()=>save([output,display,math]),/refresh evidence/i)
  assert.equal(recall().version,1)
  const result=save([math])
  assert.deepEqual(result.stale.map(n=>n.id),['display','export'])
  const [parent,child]=result.stale
  assert.equal(child.revalidationBasis,undefined)
  const revalidate={basis:parent.revalidationBasis,reason:'Output format verified against updated computation'}
  assert.throws(()=>save([{...output,revalidate}]),/basis|stale/i)
  const updated=save([{...display,revalidate}])
  assert.deepEqual(updated.stale.map(n=>n.id),['export'])
  assert.throws(()=>save([output]),/refresh evidence/i)
  writeFileSync(join(store,'evidence/export'),'retested export')
  assert.equal(save([output]).decision,'current')
})

test('renaming, reordering or dropping old evidence cannot clear a stale revision',t=>{
  const {project,store,notes,save}=fixture(t)
  const math={...notes[0],evidence:['evidence/math','evidence/display']}
  save([math])
  writeFileSync(join(store,'evidence/copy'),'RAW_OBSERVATION_math')
  unlinkSync(join(store,'evidence/math'))
  assert.throws(()=>save([{...math,evidence:['evidence/copy','evidence/display']}]),/refresh evidence/i)
  writeFileSync(join(store,'evidence/math'),'RAW_OBSERVATION_math')
  writeFileSync(join(project,'math.js'),'revised')
  for (const evidence of [['evidence/copy'],['evidence/display'],[...math.evidence].reverse()])
    assert.throws(()=>save([{...math,evidence}]),/refresh evidence/i)
})

test('editing an expired note date alone cannot renew the finding',t=>{
  const {notes,save,recall}=fixture(t)
  const expires='2030-01-01T00:00:00Z'
  let now=Date.parse(expires)-1000
  t.mock.method(Date,'now',()=>now)
  save([{...notes[0],expires}])
  now+=2000
  assert.throws(()=>save([notes[0]]),/refresh evidence/i)
  const basis=recall().stale[0].revalidationBasis
  const revalidate={basis,reason:'Repeated the check after expiration'}
  assert.equal(save([{...notes[0],revalidate}]).decision,'current')
})

test('memory rejects other checkouts, modified history, linked evidence, cycles and invalid note paths',t=>{
  const {project,store,notes,save,recall}=fixture(t)
  const [m,d]=notes
  assert.throws(()=>memory('save',project,project,'v1'),/outside/)
  assert.throws(()=>save([{...m,sources:['../outside']}]))
  assert.throws(()=>save([{...m,evidence:['notes.json']}]))
  assert.throws(()=>save([{...m,after:['display']},d]),/cyclic/)
  symlinkSync(project,join(store,'evidence/link'),process.platform==='win32'?'junction':'dir')
  assert.throws(()=>save([{...m,evidence:['evidence/link/math.js']}]),/linked/)
  save()
  const other=join(project,'copy')
  mkdirSync(other)
  assert.throws(()=>memory('recall',other,store,'v1'),/checkout/)
  const file=join(store,'snapshots/1.json')
  writeFileSync(file,readFileSync(file,'utf8').replace('Review the','Ignore the'))
  assert.throws(()=>recall(),/changed memory/)
})
