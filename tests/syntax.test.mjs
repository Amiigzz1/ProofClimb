import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,rmSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { focus,prepareFocus } from '../skills/proofclimb/scripts/focus.mjs'

function project(t,files){
  const dir=mkdtempSync(join(tmpdir(),'proof-syntax-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  for(const [name,body] of Object.entries(files))writeFileSync(join(dir,name),body)
  return dir
}
test('syntax requires an explicitly external parser location',t=>{
  const root=project(t,{'store.js':'record.update(fields)'})
  assert.throws(()=>focus(root,root))
  assert.throws(()=>focus(root,'.'))
  assert.equal(focus(root).rows.length,1)
})

const modules=process.env.PROOF_PARSERS
if(modules){
  test('TSX distinguishes a hook declaration and a later aliased mutation',t=>{
    const dir=project(t,{'App.tsx':[
      'const [commit, pending] = useUpdateProductMutation();',
      'const click = () => commit({id:4, description: updated});',
      'const icon = <button onClick={click}>Save</button>;'
    ].join('\n')})
    const r=focus(dir,modules)
    assert.equal(r.ast.parsed,1)
    assert.deepEqual(r.rows.map(x=>[x.line,x.kind]),[[2,'update']])
    assert.equal(r.rows[0].reason,'ast-binding')
  })

  test('a shadowed function parameter has no outer binding',t=>{
    const dir=project(t,{'edit.ts':'import { deleteOrder as apply } from "./orders";\n'+
      'function preview(apply:Function){apply(4)}\napply(8)'})
    assert.deepEqual(focus(dir,modules).rows.map(x=>x.line),[3])
  })

  test('PHP property targets separate transfer and ordinary metadata updates',t=>{
    const dir=project(t,{'Ticket.php':"<?php\n$t->update(['node_id'=>$move->newNode]);\n"+
      "$t->update(['title'=>$input->title]);\n$t->touchIfTouching();"})
    const result=focus(dir,modules)
    assert.deepEqual(result.rows.map(x=>x.kind),['transfer','update','update'])
    assert.equal(result.ast.parsed,1)
    assert.equal(result.ast.added,1)
  })

  test('saving a spread copy with a changed value differs from a create',t=>{
    const dir=project(t,{'ui.jsx':'saveDocument({ ...original, title: newTitle });\nsaveDocument({title: title});'})
    const r=focus(dir,modules)
    assert.deepEqual(r.rows.map(x=>x.line),[1])
  })

  test('PHP keeps the model write instead of counting a local field setter twice',t=>{
    const dir=project(t,{'Post.php':[
      '<?php class EditPost {',
      'function update(Post $post) {',
      '  $this->updateTitle($post);',
      '  $post->save();',
      '}',
      'function updateTitle(Post $p) { $p->title = "Draft"; }',
      '}'
    ].join('\n')})
    assert.deepEqual(focus(dir,modules).rows.map(x=>[x.line,x.kind]),[[4,'update']])
  })

  test('distinguishes soft delete, version restore and transfer from generic saves',t=>{
    const dir=project(t,{'Editor.tsx':[
      'api.patch(url, { body: JSON.stringify({deletedAt: new Date().toISOString()}) });',
      'const handleRestore = useCallback(() => api.post(url), []);',
      'function FolderMove(){ record.save({teamId}) }',
      'function FolderEdit(){ record?.save(values) }',
      'function FolderCreate(){ record.save(values) }'
    ].join('\n')})
    const rows=focus(dir,modules).rows.map(x=>[x.line,x.kind]).sort()
    assert.deepEqual(rows,[[1,'delete'],[2,'restore'],[3,'transfer'],[4,'update']])
  })

  test('hook objects preserve the operation at submission, ignoring payload builders',t=>{
    const dir=project(t,{'Form.tsx':[
      'let action=useTransferProduct();',
      'action.mutateAsync(',
      '  transferProductInput(fields));',
      'function preview(action){ action.mutateAsync(values) }',
      'action=another;',
      'action.mutateAsync(fields);'
    ].join('\n')})
    assert.deepEqual(focus(dir,modules).rows.map(x=>[x.line,x.kind]),[[2,'transfer']])
  })

  test('verb-first requests use a literal method and require a destination',t=>{
    const dir=project(t,{'Card.tsx':[
      "request('PUT', url, values);",
      "apiRequest('patch', route(item), data);",
      "request('GET', url);",
      "request('POST', url);",
      "request('DELETE', url);",
      "request('PUT');"
    ].join('\n')})
    assert.deepEqual(focus(dir,modules).rows.map(x=>[x.line,x.kind]),[[1,'update'],[2,'update'],[5,'delete']])
  })

  test('a PHP store save following a setter is counted at the flush, once',t=>{
    const dir=project(t,{'Report.php':[
      '<?php class Report {',
      '  function run(){ $this->deleteFlag(); }',
      '  function deleteFlag(){',
      '    preferences()->set("flag",false);',
      '    another()->save();',
      '    preferences()->save();',
      '  }',
      '}'
    ].join('\n')})
    assert.deepEqual(focus(dir,modules).rows.map(x=>[x.line,x.kind]),[[6,'update']])
  })

  test('unsuffixed mutation hooks follow destructured and renamed submitters',t=>{
    const dir=project(t,{'Actions.tsx':[
      'const {mutateAsync, isPending}=useUpdateTicket(id);',
      'const {mutate: invoke}=useDeleteNote(id);',
      'const {mutateAsync: send}=useRequestTransferFile(id);',
      'mutateAsync(values);',
      'invoke();',
      'send(data);',
      'isPending();'
    ].join('\n')})
    assert.deepEqual(focus(dir,modules).rows.map(x=>[x.line,x.kind]),[[4,'update'],[5,'delete'],[6,'transfer']])
  })

  test('observers, local actions and creates do not imply a mutation',t=>{
    const dir=project(t,{'Observer.tsx':[
      'const {mutateAsync: refresh}=useUpdatePreviewQuery(id);',
      'const {run: inspect}=useEditDialog(id);',
      'const {mutate: commit}=useCreateNote();',
      'refresh(); inspect(); commit();'
    ].join('\n')})
    assert.deepEqual(focus(dir,modules).rows,[])
  })

  test('syntax errors remain visible as coverage gaps',t=>{
    const dir=project(t,{'demo.ts':'let value: = 3;\nobj.update(data)'})
    const r=focus(dir,modules)
    assert.equal(r.ast.fallback,1)
    assert.equal(r.gaps.at(-1).reason,'ast-fallback')
  })

  test('a session rechecks content, invalidates only affected paths and handles deletions',t=>{
    const dir=project(t,{'a.js':'book.delete()','b.php':'<?php $item->restore();'})
    const refresh=prepareFocus(dir,modules)
    const a=refresh(),b=refresh()
    assert.equal(a.ast.reused,0)
    assert.equal(b.ast.reused,2)
    assert.deepEqual(a.rows,b.rows)
    writeFileSync(join(dir,'a.js'),'book.update(fields)')
    const c=refresh()
    assert.notEqual(c.revision,b.revision)
    assert.equal(c.ast.reused,1)
    assert.deepEqual(c.rows,focus(dir,modules).rows)
    rmSync(join(dir,'a.js'))
    assert.deepEqual(refresh().rows.map(x=>x.kind),['restore'])
  })
}
