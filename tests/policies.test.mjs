import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,rmSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { policies } from '../skills/proofclimb/scripts/policies.mjs'
import { judge } from '../skills/proofclimb/scripts/judge.mjs'

function fixture(t,files){
  const root=mkdtempSync(join(tmpdir(),'proof-policy-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  for(const [f,text] of Object.entries(files))writeFileSync(join(root,f),text)
  return root
}

test('documentation and history disagreement yields review with exact evidence and a source hint',t=>{
  const root=fixture(t,{
    'rules.md':'Invoices can be deleted.',
    'CHANGELOG.md':'Invoices cannot be deleted.',
    'api.js':'invoice.delete()'
  })
  const a=policies(root)
  assert.equal(a.candidates.length,2)
  assert.equal(a.candidates[0].type,'history')
  assert.equal(a.candidates[1].line,1)
  assert.equal(a.candidates[1].sites.length,1)
  assert.equal(a.conflicts.length,1)
  assert.equal(a.status,'review')
  assert.deepEqual(a,policies(root))
  writeFileSync(join(root,'rules.md'),'Invoices can be restored.')
  assert.notEqual(policies(root).revision,a.revision)
})

test('structured history preserves commit identity, malformed history is a gap',t=>{
  const root=fixture(t,{'history.json':JSON.stringify([{commit:'deadbeef',subject:'Reassign pending orders'}])})
  const c=policies(root).candidates[0]
  assert.equal(c.commit,'deadbeef')
  assert.equal(c.record,1)
  assert.equal(c.kind,'transfer')
  writeFileSync(join(root,'history.json'),'[{}]')
  assert.equal(policies(root).skips['invalid-history'],1)
})

test('test assertions may inherit a nearby operation with a separate anchor',t=>{
  const root=fixture(t,{'BoardTest.php':"<?php\nfunction testRestore() {\n$card->restore();\n$this->assertTrue($ok);\n}"})
  const hint=policies(root).candidates.find(c=>c.line===4)
  assert.equal(hint.kind,'restore')
  assert.equal(hint.anchor,3)
  assert.equal(hint.type,'test')
})

test('a value in an assertion does not override a restore case title',t=>{
  const root=fixture(t,{'RevisionTest.php':"<?php\nfunction test_restore_page() {\n"+'$x->asEditor();\n'.repeat(14)+
    "$this->assertEquals('Updated value', $value);\n}\nfunction test_other() {\n$this->assertTrue($ok);\n}"})
  const a=policies(root)
  assert.equal(a.candidates.find(c=>c.line===17)?.kind,'restore')
  assert.equal(a.candidates.find(c=>c.line===17)?.anchor,2)
  assert.ok(!a.candidates.some(c=>c.line>17))
})

test('Arabic guidance, link removal and private lines',t=>{
  const root=fixture(t,{'rules.md':'لا يجوز نقل الطلب المغلق\nيجب تحديث الكمية\nsecret should be updated\nDelete a draft. [ref](https://example.org/path)'})
  const a=policies(root)
  assert.equal(a.candidates[0].modality,'restrict')
  assert.deepEqual(a.candidates.map(r=>r.kind),['transfer','update','delete'])
  assert.equal(a.skips['skipped-line'],1)
  assert.ok(!JSON.stringify(a).includes('example.org'))
})

test('mined claims cannot independently declare a regression',t=>{
  const root=fixture(t,{'rules.md':'You must never delete closed orders.'})
  const c=policies(root).candidates[0]
  const scope='orders',revision='v2'
  const result=judge([{id:'delete',observations:{origin:'service',scope,revision,control:true,
    left:2,right:1,repeatLeft:2,repeatRight:1},rules:[
    {scope,revision,authority:c.authority,id:c.id,origin:'notes',source:c.file,relation:'equal'}]}])
  assert.equal(result.cases[0].reason,'no-independent-rule')
})
