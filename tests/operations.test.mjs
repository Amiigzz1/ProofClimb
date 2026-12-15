import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { operations,extractOperations } from '../skills/proofclimb/scripts/operations.mjs'

function parse(file,src){
  const result=[]
  extractOperations(file,src,x=>result.push(x),reason=>assert.fail(reason))
  return result
}

test('typed Laravel controller follows validated fields and soft lifecycle',()=>{
  const rows=parse('app/Http/Tasks.php',String.raw`<?php
    class Jobs extends Controller {
      function store(Job $job): Response {
        $job->update(Request::validate(['title' => ['required']]));
        $job->delete(); $job->restore(); $job->forceDelete();
      }
    }`)
  assert.deepEqual(rows.map(x=>x.kind),['update','delete','restore','delete'])
  assert.deepEqual(rows[0].fields,['title'])
  assert.equal(rows[0].handler,'store')
  assert.equal(rows[1].stack,'laravel')
})

test('PHP store movement, assignment, timestamps and local ordering remain distinct',()=>{
  const rows=parse('Model.php',"<?php $db->table('cards')->update(['lane_id'=>$to,'rank'=>2]);"+
    "$db->update(['moved_at'=>now()]); $db->update(['position'=>1]); $db->update(array('owner_id'=>$to));")
  assert.deepEqual(rows.map(r=>r.kind),['transfer','update','update','transfer'])
  assert.equal(rows[0].model,'cards')
})

test('Node captures writes before save, scope, filter vs payload and deletion markers',()=>{
  const rows=parse('catalog.ts','const apply = async () => { item.ownerId = dst; await item.save(); };\n'+
    'Item.updateOne({ownerId: 3}, {$set: {title: n}}); repo.update({deletedAt: now()}); repo.update({deletedAt:null})')
  assert.deepEqual(rows.map(r=>r.kind),['transfer','update','delete','restore'])
  assert.equal(rows[0].handler,'apply')
  assert.deepEqual(rows[1].fields,['title'])
})

test('PHP prepared SQL, JS direct SQL and fake strings',()=>{
  const rows=parse('save.php',"<?php $sql='UPDATE tickets SET owner_id = :next WHERE id = :id'; $pdo->prepare($sql);")
  assert.equal(rows[0].kind,'transfer')
  assert.equal(rows[0].receiver,'tickets')
  assert.deepEqual(parse('worker.js','db.query("DELETE FROM tasks WHERE id=?");').map(r=>r.kind),['delete'])
  assert.deepEqual(parse('fake.js','/* o.delete(); */ const msg="o.restore()"; const r=/obj.remove\\(\\)/; function patch(){}; cache.delete(1);'),[])
})

test('React request matches only normalized method and path across registrations',t=>{
  const root=mkdtempSync(join(tmpdir(),'proof-ops-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  writeFileSync(join(root,'Page.tsx'),"const action=()=>fetch('/books/{book}',{method:'PATCH'}); const x=<a onClick={()=>deleteBook(i)}>X</a>")
  writeFileSync(join(root,'server.js'),"router.patch('/books/:id', (req,res)=>repo.update({count:1}));router.delete('/books/:id',remove);")
  writeFileSync(join(root,'server.test.js'),'o.delete()')
  const a=operations(root)
  assert.equal(a.links[0].state,'candidate')
  assert.equal(a.sites.find(s=>s.method==='update').path,'/books/{}')
  assert.equal(a.sites.filter(s=>s.stack==='react').length,2)
  assert.equal(a.sites.filter(s=>s.layer==='route').length,2)
  assert.deepEqual(a,operations(root))
  writeFileSync(join(root,'alt.js'),"app.patch('/books/:other',f)")
  assert.equal(operations(root).links[0].state,'ambiguous')
})

test('prefixed actions, query hooks and string utilities do not collapse into one kind',()=>{
  const rows=parse('View.jsx','onTransferCard(id); handleDeleteCard(id); doUpdateList(x); useDeleteCardMutation(); title.replace("x","y");')
  assert.deepEqual(rows.map(r=>r.kind),['transfer','delete','update'])
})

test('long payload order does not change inference, paired ids and SQL prefixes count',()=>{
  const fields=Array.from({length:40},(_,i)=>'f'+i+':1').join(',')
  const a=parse('agent.js','o.update({'+fields+',ownerId:b}); repo.setPostFields(id,{groupId,oldGroupId});')
  assert.equal(a[0].kind,'transfer')
  assert.equal(a[0].clipped,true)
  assert.equal(a[1].kind,'transfer')
  const b=parse('model.php','<?php $db->query("UPDATE " . PREFIX . "records SET amount = " . $amount);')
  assert.equal(b[0].kind,'update')
  assert.equal(b[0].receiver,'dynamic_records')
})

test('repository save with an existing model needs an update handler',()=>{
  const sample="$repo->save($data,$task);"
  const rows=parse('app/Http/Jobs.php','<?php function update($task){'+sample+'} function store(){'+sample+'}')
  assert.deepEqual(rows.map(r=>r.kind),['update'])
})

test('malformed input becomes a gap and sensitive names do not escape',()=>{
  const gaps=[]
  extractOperations('a.js','update({',()=>assert.fail(),g=>gaps.push(g))
  assert.deepEqual(gaps,['syntax-or-limit'])
  const rows=parse('a.jsx','updateTask({name:foo, secretKey:val, token:value})')
  assert.deepEqual(rows[0].fields,['name'])
})
