import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,rmSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { focus,score } from '../skills/proofclimb/scripts/focus.mjs'
import { operations } from '../skills/proofclimb/scripts/operations.mjs'
import { policies } from '../skills/proofclimb/scripts/policies.mjs'

function project(t,files){
  const dir=mkdtempSync(join(tmpdir(),'proof-focus-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  for(const [file,text] of Object.entries(files))writeFileSync(join(dir,file),text)
  return dir
}
const row=(line,kind='update')=>({file:'item.js',line,task:'operations',kind})
const revision='a'.repeat(64)
const oracle={revision,exhaustive:true,files:['item.js'],rows:[row(1),row(2),row(4,'delete')]}

test('one traversal produces scoped evidence with the broad scan revision',t=>{
  const dir=project(t,{'item.js':'item.update({total: 1});\nitem.update({total: 2});',
    'README.md':'Orders must keep their original dates after an update.'})
  const result=focus(dir)
  assert.equal(result.revision,policies(dir).revision)
  assert.equal(result.revision,operations(dir).revision)
  assert.equal(result.rows.length,3)
  assert.deepEqual(result,focus(dir))
  assert.ok(result.rows.every(x=>!Object.hasOwn(x,'quote')))
})

test('avoid wrappers and code fences but retain consequential assertions',t=>{
  const dir=project(t,{'View.tsx':'onDeleteRecord(id); deleteHandler(id); client.del(id)',
    'RulesTest.php':"<?php\nfunction test_update_keeps_prior_link() {\n$x->assertStatus(200);\n$x->assertTrue($ok);\n}",
    'guide.md':'~~~js\n// You must delete a record\n~~~\nDeleting an item also clears its tags.'})
  const result=focus(dir)
  assert.deepEqual(result.rows.map(x=>[x.file,x.line]),[
    ['View.tsx',1],['RulesTest.php',2],['RulesTest.php',4],['guide.md',4]
  ])
  assert.ok(result.deferred.operations>=2)
})

test('SQL held in a variable is evidence at execution, reassignment cancels it',t=>{
  const dir=project(t,{'store.php':"<?php\n$sql='DELETE FROM ' . TABLE_ID . ' WHERE id=?';\n$db->query($sql);\n"+
    "$sql='SELECT id FROM records';\n$db->query($sql);\n"+
    '$sql="UPDATE $table SET owner_id = $next WHERE id=?";\n$db->sql_query($sql);'})
  assert.deepEqual(focus(dir).rows.map(x=>[x.line,x.kind]),[[3,'delete'],[7,'transfer']])
})

test('assignment removal and a later conditional assignment are distinct',t=>{
  const dir=project(t,{'store.php':'<?php\n$r->owner_id=null; $r->save();\n'+
    'if ($ready) { $r->owner_id=$next; }\nif (!$r->save()) { return; }'})
  assert.deepEqual(focus(dir).rows.map(x=>x.kind),['update','transfer'])
})

test('bulk assignment, chained persistence and detach produce different actions',t=>{
  const dir=project(t,{'edit.js':'Object.assign(record,patch); record.save()',
    'model.php':"<?php $item->fill(['current_team_id'=>$next])->save();\n$item->groups()->detach();"})
  assert.deepEqual(focus(dir).rows.map(r=>r.kind),['update','transfer','delete'])
})

test('state assertions before the first visible operation remain setup',t=>{
  const dir=project(t,{'CartTest.php':"<?php\nfunction test_removal() {\n$bag->delete();\n}\n"+
    "function test_delete_clears_lines() {\n$this->assertSame(3,count($lines));\n$bag->delete();\n$this->assertSame(0,count($lines));\n}"})
  assert.deepEqual(focus(dir).rows.map(r=>r.line),[5,8])
})

test('a restore policy mentioning its soft-deleted input has a single effect',t=>{
  const dir=project(t,{'manual.md':'Restoring a soft deleted item will return it to the queue.'})
  assert.deepEqual(focus(dir).rows.map(x=>x.kind),['restore'])
})

test('score uses exact file, task, line and kind. Repeated predictions count once',()=>{
  const result=score({revision,rows:[row(1),row(1),row(2,'transfer'),{...row(9),file:'other.js'}]},oracle)
  assert.equal(result.overall.precision,1/2)
  assert.equal(result.overall.recall,1/3)
  assert.equal(result.overall.f1,2/5)
  assert.equal(result.outOfScope,1)
  assert.equal(result.policies.precision,null)
  assert.equal(result.policies.recall,null)
  assert.equal(result.overall.fn,2)
})

test('stale, partial and duplicate oracles cannot score',()=>{
  for(const diff of [{revision:'a'}, {exhaustive:false}, {files:['other']}, {rows:[row(1),row(1)]}]){
    assert.throws(()=>score({revision,rows:[]},{...oracle,...diff}))
  }
  assert.throws(()=>score({revision,rows:[row(-1)]},oracle))
  const {overall}=score({revision,rows:[]},oracle)
  assert.equal(overall.precision,null)
  assert.equal(overall.recall,0)
})
