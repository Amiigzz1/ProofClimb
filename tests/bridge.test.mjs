import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, linkSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { bridge } from '../skills/proofclimb/scripts/bridge.mjs'

const cli = fileURLToPath(new URL('../skills/proofclimb/scripts/hc.mjs', import.meta.url))
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'bridge-local-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  function write(file, code) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), code)
  }
  return { root, write }
}

test('a grouped API route links an axios template to a controller, its form rules, service and model', t => {
  const { root, write } = fixture(t)
  write('routes/api.php', String.raw`<?php
use App\Http\Controllers\CatalogController as Catalog;
Route::prefix('v2')->middleware('example')->group(function () {
  Route::group(['prefix' => 'library'], function () {
    Route::patch('/books/{book}', [Catalog::class, 'update'])->name('save');
  });
});`)
  write('app/Http/Controllers/CatalogController.php', String.raw`<?php
namespace App\Http\Controllers;
use App\Http\Requests\EditBookRequest;
use App\Services\CatalogService;
class CatalogController {
  public function __construct(private CatalogService $catalog) {}
  public function update(EditBookRequest $request) {
    $title = $request->input('title');
    $book = $this->catalog->edit($title);
    return response()->json(['id' => $book->id, 'saved' => true]);
  }
}`)
  write('app/Http/Requests/EditBookRequest.php', String.raw`<?php
namespace App\Http\Requests;
class EditBookRequest extends FormRequest {
  public function rules(): array {
    return ['title' => ['required', 'string'], 'shelf' => 'string'];
  }
}`)
  write('app/Services/CatalogService.php', String.raw`<?php
namespace App\Services;
use App\Models\Book;
class CatalogService {
  public function edit($title) {
    return Book::where('title', $title)->first();
  }
}`)
  write('app/Models/Book.php', '<?php namespace App\\Models; class Book extends Model {}')
  write('resources/js/edit.ts', [
    'async function edit(book: Book) {',
    '  const result = await axios.patch(\x60/api/v2/library/books/\x24{book.id}?sort=asc\x60, { name: book.title });',
    '  return result.data.updated;',
    '}'
  ].join('\n'))
  const before = readdirSync(root, { recursive: true })
  const result = bridge(root)
  assert.deepEqual(result.gaps, [])
  assert.equal(result.layer, 'source')
  assert.equal(result.traces.length, 1)
  const [trace] = result.traces
  assert.equal(trace.state, 'candidate')
  assert.equal(trace.client.path, '/api/v2/library/books/{value}')
  assert.equal(trace.client.line, 2)
  assert.equal(trace.routes[0].path, '/api/v2/library/books/{book}')
  assert.equal(trace.routes[0].controller, 'App\\Http\\Controllers\\CatalogController')
  assert.equal(trace.routes[0].line, 5)
  assert.equal(trace.action.line, 7)
  assert.equal(trace.action.validation[0].line, 5)
  assert.equal(trace.action.validation[0].file, 'app/Http/Requests/EditBookRequest.php')
  assert.deepEqual(trace.action.inputs, [{ name: 'title', line: 8 }])
  assert.equal(trace.action.calls[0].methodAt.line, 5)
  assert.equal(trace.action.calls[0].calls[0].classAt.file, 'app/Models/Book.php')
  assert.deepEqual(trace.differences.map(d => d.field), ['title', 'updated'])
  assert.deepEqual(trace.differences.map(d => d.line), [5, 3])
  assert.deepEqual(readdirSync(root, { recursive: true }), before)
  assert.deepEqual(bridge(root), result)
})

test('a fetch JSON body and literal response retain keys and locations but omit values and queries', t => {
  const { root, write } = fixture(t)
  write('routes/web.php', `<?php
Route::controller(TagController::class)->prefix('tools')->group(function () {
  Route::post('tags', 'create');
});`)
  write('TagController.php', `<?php class TagController {
  function create(Request $request) {
    $request->validate(['label' => 'required|string', 'note' => 'required_if:label,x', 'password' => 'required']);
    return ['ok' => true, 'message' => 'DO_NOT_EMIT'];
  }
}`)
  write('web.js', `async function tag(label) {
    const response = await fetch('/tools/tags?x=DO_NOT_EMIT#tag', {
      method: 'post', body: JSON.stringify({label, note: 'DO_NOT_EMIT'})
    })
    const payload = await response.json()
    console.log(payload.ok)
  }`)
  const result = bridge(root)
  const [trace] = result.traces
  assert.equal(trace.state, 'candidate')
  assert.equal(trace.client.path, '/tools/tags')
  assert.deepEqual(trace.client.reads, [{ name: 'ok', line: 6 }])
  assert.deepEqual(trace.action.validation.map(k => k.required), [true,false])
  assert.equal(trace.client.openBody, false)
  assert.deepEqual(trace.differences, [])
  assert.doesNotMatch(JSON.stringify(result), /DO_NOT_EMIT|password/)
})

test('resource methods respect only, except, explicit prefix and focused selectors', t => {
  const { root, write } = fixture(t)
  write('routes/api.php', `<?php
Route::apiResource('shelves', Shelf::class)->only(['index','update','create']);
Route::resource('books', Book::class)->except('show', 'edit', 'destroy');
Route::match(['GET','POST'], '/mirror', Mirror::class);
`)
  write('service.php', `<?php
class Shelf { function index() {} function update() {} }
class Book { function index() {} function store() {} }
class Mirror { function __invoke() {} }`)
  write('ui.mjs', `axios.put('/v3/shelves/' + shelfId, {name})
fetch('/v3/mirror')
axios({url:'/v3/mirror',method:'POST',data:{label}})`)
  const all = bridge(root, '--api-prefix','/v3')
  assert.equal(all.summary.routes, 10)
  assert.equal(all.traces.length, 3)
  assert.ok(all.traces.every(t => t.state === 'candidate'))
  assert.equal(all.traces[1].routes[0].action, '__invoke')
  assert.deepEqual(all.traces[2].client.sends.map(f => f.name), ['label'])
  const result = bridge(root, '--api-prefix','/v3','--method','put','--path','/v3/shelves/{id}')
  assert.equal(result.traces.length, 1)
  assert.equal(result.traces[0].routes[0].action, 'update')
  assert.equal(result.otherRoutes.length, 0)
  assert.equal(bridge(root, '--api-prefix','/').otherRoutes[0].route.path, '/shelves')
})

test('overlap, ambiguous classes, wrong verb, unknown handler and unmatched requests stay unresolved', t => {
  const { root, write } = fixture(t)
  write('routes/web.php', `<?php
Route::get('/books/{id}', [Book::class, 'show']);
Route::get('/books/recent', [Book::class, 'recent']);
Route::get('/catalog', [Catalog::class, 'show']);
Route::get('/note', [Missing::class, 'show']);
Route::get('/archive/{year?}', function () {});
Route::post('/submit', [Book::class, 'post']);`)
  write('A.php', '<?php class Catalog { function show() {} }')
  write('B.php', '<?php class Catalog { function show() {} }')
  write('Book.php', '<?php class Book { function show() {} function recent() {} function post() {} }')
  write('app.js', `fetch('/books/recent')
fetch('/catalog')
fetch('/note')
fetch('/archive')
fetch('/submit')
fetch('/unlinked')`)
  const result = bridge(root)
  assert.deepEqual(result.traces.map(t => t.state),
    ['ambiguous','ambiguous-action','unresolved-action','unresolved-action','method-mismatch','unmatched'])
  assert.equal(result.traces[0].routes.length, 2)
  assert.ok(result.traces.every(t => !t.action && !t.differences))
  assert.equal(result.otherRoutes.length, 1)
  assert.equal(result.otherRoutes[0].route.path, '/submit')
})

test('unsupported and open expressions never become closed evidence', t => {
  const { root, write } = fixture(t)
  write('routes/web.php', `<?php
Route::prefix($prefix)->group(function () { Route::get('not-real', Action::class); });
Route::get($name, Action::class);
Route::post('compute', Action::class);`)
  write('Action.php', `<?php class Action {
    function __invoke(Request $request) {
      $request->validate(['input' => 'required']);
      if ($request->boolean('flag')) return ['value'=>1];
      return $service->render();
    }
  }`)
  write('page.ts', `fetch(dynamicUrl)
fetch('/compute', {method: action})
fetch('https://example.invalid/compute')
const result = await axios.post('/compute', {...body, other})
console.log(result.data.unknown)`)
  const result = bridge(root)
  assert.equal(result.summary.routes, 1)
  assert.equal(result.traces.length, 1)
  assert.ok(result.traces[0].client.openBody)
  assert.ok(result.traces[0].action.response.open)
  assert.deepEqual(result.traces[0].differences, [])
  assert.ok(result.summary.gaps >= 5)
  assert.doesNotMatch(JSON.stringify(result), /example\.invalid|not-real/)
})

test('ignore comments, literals, unrelated receiver names, tests, generated sources, hard links and dependency files', t => {
  const { root, write } = fixture(t)
  write('routes/web.php', `<?php
/* Route::get('/dead-a', A::class); */
# Route::get('/dead-b', A::class);
$note = "Route::get('/dead-c', A::class);";
Route::get('/live', A::class);`)
  write('app.js', `// fetch('/dead-d')
/* axios.get('/dead-e') */
const label = 'fetch("/dead-f")'
obj.fetch('/dead-g')
const re = /fetch[(]x[)]/
fetch('/live')
throw new Error('MUST NOT RUN')`)
  write('tests/example.js', "fetch('/dead-h')")
  write('vendor/lib.js', "fetch('/dead-i')")
  write('dist/page.js', "fetch('/dead-j')")
  write('example.min.js', "fetch('/dead-k')")
  write('settings.secret.js', "fetch('/dead-l')")
  write('linked.js', "fetch('/dead-m')")
  linkSync(join(root, 'linked.js'), join(root, 'another.js'))
  write('app.generated.js', "fetch('/dead-n')")
  write('ignored.js', "// Code generated by tools, do not edit\nfetch('/dead-o')")
  const result = bridge(root)
  assert.equal(result.summary.routes, 1)
  assert.equal(result.traces.length, 1)
  assert.equal(result.traces[0].client.path, '/live')
  assert.equal(result.skipped.links, 2)
  assert.doesNotMatch(JSON.stringify(result), /dead-|MUST NOT RUN/)
  assert.equal(existsSync(join(root, 'atlas.json')), false)
})

test('hc uses the same result as the API, reports partial output and rejects unsafe or malformed options', t => {
  const { root, write } = fixture(t)
  write('app.js', "fetch('/one'); fetch('/two')")
  write('broken.js', "fetch('/three'")
  const cliRun = (...args) => spawnSync(process.execPath, [cli,'bridge',root,...args], {
    encoding: 'utf8', windowsHide: true, timeout: 15000
  })
  const result = cliRun('--limit','1')
  assert.equal(result.status, 0, result.stdout + result.stderr)
  const report = JSON.parse(result.stdout)
  assert.deepEqual(report, bridge(root, '--limit','1'))
  assert.deepEqual(report.reached, ['limit'])
  assert.equal(report.summary.selectedClients, 2)
  assert.equal(report.gaps[0].reason, 'unsupported-syntax-or-token-limit')
  for (const flags of [['--limit','0'],['--path','http://example.invalid'],['--limit','1','--limit','2'],
    ['--method','UNKNOWN'],['--api-prefix','/v{version}'],['--unknown','1'],['--method']])
    assert.throws(() => bridge(root, ...flags), /bridge ROOT/)
  const bad = cliRun('--path','//external.invalid')
  assert.equal(bad.status, 2)
  assert.equal(JSON.parse(bad.stdout).decision, 'pending')
})

test('named Vue requests resolve grouped names and default resource names, leaving collisions visible', t => {
  const { root, write } = fixture(t)
  write('routes/api.php', `<?php
Route::name('reports.')->prefix('workspace')->group(function () {
  Route::post('/export', [Report::class, 'export'])->name('csv');
  Route::apiResource('reports', Report::class)->only(['show']);
});
Route::get('/north', [Report::class, 'show'])->name('same');
Route::get('/south', [Report::class, 'show'])->name('same');
`)
  write('Report.php', `<?php
class Report {
  function export(Request $request) {
    $request->validate(['name' => 'required|string', 'type' => ['sometimes', 'required']]);
    return ['ok' => true];
  }
  function show() {}
}`)
  write('ui/Page.vue', `<template>fetch('/ignored')</template>
<!-- <script>fetch('/also-ignored')</script> -->
<script setup lang="ts">
import http from 'axios'
const res = await http.post<Result<Item>>(route('reports.csv'), {name})
if (res.data.ok) { await http.get(route('reports.reports.show', report)) }
fetch(route('same'))
</script>`)
  const { traces } = bridge(root)
  assert.equal(traces.length, 3)
  assert.equal(traces[0].client.line, 5)
  assert.equal(traces[0].routes[0].path, '/api/workspace/export')
  assert.deepEqual(traces[0].differences, [])
  assert.deepEqual(traces[0].client.reads.map(k => k.name), ['ok'])
  assert.equal(traces[1].routes[0].path, '/api/workspace/reports/{id}')
  assert.equal(traces[2].state, 'ambiguous')
  assert.equal(bridge(root, '--path','/api/workspace/export').traces.length, 1)
})

test('path overlap and nested response reads preserve scope and flag only closed literal shapes', t => {
  const { root, write } = fixture(t)
  write('routes/web.php', `<?php
Route::get('labels/{id}', [Tags::class, 'show']);
Route::post('labels', [Tags::class, 'save']);
`)
  write('Tags.php', `<?php class Tags {
    function show() { return ['name' => 'placeholder']; }
    function save() { return response()->json(['name' => 'placeholder']); }
  }`)
  write('ui.svelte', `<script>
const result = await axios.get('/labels/' + id)
function other(result) { console.log(result.data.unrelated) }
function use() { const result = await axios.post('/labels', {name}); return result.data.id }
if (ready) { consume(result.data.name) }
</script>`)
  const { traces } = bridge(root)
  assert.equal(traces.length, 2)
  assert.deepEqual(traces[0].client.reads.map(k => k.name), ['name'])
  assert.deepEqual(traces[0].differences, [])
  assert.deepEqual(traces[1].differences.map(k => k.field), ['id'])
})

test('dynamic request options and JSON replacers cannot establish a closed request body', t => {
  const { root, write } = fixture(t)
  write('routes/web.php', "<?php Route::post('/counter', Counter::class);")
  write('Counter.php', `<?php class Counter {
    function __invoke(Request $request) {
      $request->validate(['count' => 'required']);
    }
  }`)
  write('counter.js', `fetch('/counter', {method:'POST', ...opts})
axios.request({method:'POST',url:'/counter',data:{count}})
fetch('/counter', {method:'POST',body:JSON.stringify({foo},transform)})`)
  const result = bridge(root)
  assert.equal(result.traces.length, 2)
  assert.deepEqual(result.traces.map(t => t.client.openBody), [false,true])
  assert.equal(result.gaps[0].reason, 'dynamic-client-options')
  assert.ok(result.traces.every(t => t.differences.length === 0))
})

test('status guards keep alternate payloads visible without comparing them with a successful return', t => {
  const { root, write } = fixture(t)
  write('routes/web.php', "<?php Route::post('/labels', Labels::class);")
  write('Labels.php', `<?php class Labels {
    function __invoke(Request $request) {
      return response()->json(['label' => 'sample']);
    }
  }`)
  write('labels.js', `async function label() { const reply = await fetch('/labels', {method:'POST'})
const body = await reply.json()
if (reply.status !== 200) return { code: reply.status, names: Object.keys(body.issues ?? {}) }
if (!reply.ok) { consume(body.detail) }
if (reply.ok) { consume(body.label) } else { consume(body.reason) }
if (reply.status >= 400) throw new Error(body.message)
if (reply.status === 200) { consume(body.missingOnSuccess) }
return body.missingAfterGuard }`)
  const [trace] = bridge(root).traces
  assert.equal(trace.action.response.status, 200)
  assert.deepEqual(trace.conditionalReads.map(k => k.name), ['issues','detail','reason','message'])
  assert.deepEqual(trace.conditionalReads.map(k => k.guard.line), [3,4,5,6])
  assert.ok(trace.conditionalReads.every(k => k.reason === 'other-response-status'))
  assert.deepEqual(trace.differences.map(d => d.field), ['missingOnSuccess','missingAfterGuard'])
})

test('status conditions are tied to the exact client and literal server status, including unknowns', t => {
  const { root, write } = fixture(t)
  write('routes/web.php', `<?php
Route::post('/new', [Notice::class,'create']);
Route::get('/state', [Notice::class,'read']);`)
  write('Notice.php', `<?php class Notice {
    function create() { return response()->json(['id'=>1], 201); }
    function read() { return response()->json(['id'=>1], $status); }
  }`)
  write('notices.js', `async function notices() { const first = await axios.post('/new', {label})
const second = await fetch('/state')
const state = await second.json()
if (first.status !== 200) { consume(first.data.wrongKey) }
if (first.status === 400) { consume(first.data.problem, state.unguarded) }
if (!second.ok) return state.conditional }`)
  const [first, second] = bridge(root).traces
  assert.equal(first.action.response.status, 201)
  assert.deepEqual(first.differences.map(k => k.field), ['wrongKey'])
  assert.deepEqual(first.conditionalReads.map(k => k.name), ['problem'])
  assert.equal(second.action.response.status, null)
  assert.deepEqual(second.differences.map(k => k.field), ['unguarded'])
  assert.deepEqual(second.conditionalReads.map(k => k.reason), ['unknown-response-status'])
})
