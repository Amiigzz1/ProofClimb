import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join,dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { autoflow } from '../skills/proofclimb/scripts/autoflow.mjs'

function project(t,files){
  const root=mkdtempSync(join(tmpdir(),'pc-flow-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  for(const [name,body] of Object.entries(files)){
    mkdirSync(dirname(join(root,name)),{recursive:true})
    writeFileSync(join(root,name),body)
  }
  return root
}

test('join Laravel group paths and Blade target without executing the project',t=>{
  const root=project(t,{
    'composer.json':'{"require":{"laravel/framework":"*"}}',
    'routes/web.php':"<?php Route::group(['prefix'=>'shelves'],function(){\n"+
       "Route::get('create', [C::class,'create']); Route::post('store',[C::class,'store']);\n"+
       "Route::get('edit/{shelf}',[C::class,'edit']);Route::post('update/{shelf}',[C::class,'update']);});",
    'create.blade.php':"<form action=\"{{ route('shelves.store') }}\"></form>",
    'update.blade.php':"<form action=\"{{ route('shelves.update',$id) }}\"></form>"
  })
  const result=autoflow(root)
  assert.deepEqual(result.stack,['Laravel'])
  assert.equal(result.decision,'review')
  assert.deepEqual(result.flows.map(x=>[x.resource,x.action,x.layers]),
    [['shelves','create',3],['shelves','update',3]])
  assert.equal(result.flows[1].evidence.find(x=>x.role==='write').path,'/shelves/update/{shelf}')
  assert.deepEqual(autoflow(root),result)
})

test('matches React RPC calls to SQL declarations in either traversal order',t=>{
  for(const path of ['a.sql','z/directory/schema.sql']){
    const root=project(t,{[path]:'CREATE TABLE IF NOT EXISTS note_item(id INTEGER);',
      'package.json':'{"dependencies":{"react":"*"}}',
      'app.tsx':'async function edit(){ await apiClient.updateNoteItem({title: name}) }'})
    const report=autoflow(root)
    assert.deepEqual(report.stack,['React'])
    assert.equal(report.flows.length,1)
    assert.deepEqual(report.flows[0].evidence.map(x=>x.role),['client','schema'])
  }
})

test('comments, generated views, test sources and untrusted commands are not workflows',t=>{
  const root=project(t,{
    'demo.ts':'// api.createOrder(data)\nconst msg="api.deleteOrder(body)"',
    'archived.test.js':'service.createItem(values)',
    'tests/x.php':"<?php Route::post('/orders', C::class);",
    'storage/framework/views/cache.php':"<?php Route::post('/cached', C::class);",
    'a.blade.php':"{{-- <form action=\"{{ route('orders.store') }}\"> --}}",
    'package.json':'{"scripts":{"test":"echo never-start-a-process"}}',
    'services.ts':'client.createPassword(value);'
  })
  const r=autoflow(root)
  assert.deepEqual(r.flows,[])
  assert.equal(JSON.stringify(r).includes('never-start-a-process'),false)
})

test('invalid source remains a gap and repeated route owners stay visible',t=>{
  const root=project(t,{
    'package.json':'{',
    'a.php':"<?php Route::post('tasks/store', 'One'); Route::post('tasks/store', 'Two');"
  })
  const report=autoflow(root)
  assert.equal(report.gaps.length,1)
  assert.equal(report.flows[0].evidence.length,2)
  assert.equal(report.flows[0].layers,1)
})

test('preserves a chained route prefix and reports restricted resources',t=>{
  const file="<?php Route::prefix('admin')->group(function(){Route::get('books/create',C::class);});"
  const good=autoflow(project(t,{'a.php':file}))
  assert.equal(good.flows[0].evidence[0].path,'/admin/books/create')
  const other=autoflow(project(t,{'x.php':"<?php Route::resource('books',C::class)->only(['index']);"}))
  assert.equal(other.gaps.length,1)
  assert.deepEqual(other.flows,[])
})
