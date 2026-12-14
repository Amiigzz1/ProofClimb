import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { linkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { htmlDashboard, readDashboard } from '../skills/proofclimb/scripts/dashboard.mjs'
import { fingerprint } from '../skills/proofclimb/scripts/panel.mjs'

const cli = fileURLToPath(new URL('../skills/proofclimb/scripts/dashboard.mjs', import.meta.url))
const snapshot = html => JSON.parse(html.match(/<script type="application\/json" id="snapshot">(.+)<\/script>/)[1])
const hash = s => createHash('sha256').update(s.replace(/\r\n?/g, '\n')).digest('base64')

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'hc dashboard '))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const run = join(base, 'records')
  mkdirSync(run)
  const put = (name, data) => writeFileSync(join(run, name + '.json'), JSON.stringify(data))
  const render = (...args) => spawnSync(process.execPath, [cli, run, ...args], { encoding:'utf8' })
  return { base, run, put, render }
}

test('the dashboard embeds only selected metadata and does not write to the run', t => {
  const { run, put, render } = fixture(t)
  const graph = { nodes: [{ id:'a', label:'desk', kind:'field' }, { id:'b', label:'send', kind:'effect' }],
    edges: [{ from:'a', to:'b', kind:'notify' }], rules:[{ id:'rule:a', location:'send.js:2', status:'candidate' }] }
  put('graph', { ...graph, hashes:{ private:'PRIVATE_MARKER' } })
  put('evidence', { text:'PRIVATE_MARKER' })
  put('team', { agents: [{ role:'qa', state:'waiting', basis:'PRIVATE_MARKER' }] })
  put('lab', { scenarios:0, mutations:{ killed:0, survived:0, score:null } })
  put('relationships',{decision:'pending',covered:17,required:18,cells:[{value:'PRIVATE_MARKER'}],
    gaps:[{actor:'east',phase:'after',surface:'receipt',reason:'Missing',signals:['PRIVATE_MARKER']}]})
  put('history', { rounds:[{ id:'1', decision:'reject', recovery:'Recheck the old output' }] })
  put('report', { claims:[{ check:'issued', before:false, after:true, contents:'PRIVATE_MARKER' }] })
  const before = fingerprint(run)
  const result = render('--ar')
  assert.equal(result.status, 0, result.stderr)
  assert.equal(before, fingerprint(run))
  assert.doesNotMatch(result.stdout, /PRIVATE_MARKER/)
  const data = snapshot(result.stdout)
  assert.deepEqual(data.graph, graph)
  assert.deepEqual(data.report.claims, [{ check:'issued', before:false, after:true }])
  assert.equal(data.lab.mutations.score, null)
  assert.equal(data.relationships.covered,17)
  assert.equal(data.relationships.gaps[0].surface,'receipt')
  assert.equal(data.history.rounds[0].decision, 'reject')
  assert.equal(data.runtime, undefined)
})

test('a scoped report exposes its recorded relationship counts and lab summary',()=>{
  const data=snapshot(htmlDashboard({report:{coverage:{covered:8,required:8,digest:'ignore'},
    lab:{decision:'pass',scenarios:3,killed:2,survived:0}}}))
  assert.deepEqual(data.relationships,{covered:8,required:8})
  assert.equal(data.lab.scenarios,3)
  assert.equal(data.lab.mutations.killed,2)
})

test('snapshot text cannot become executable markup, both locales include valid inline CSP hashes', () => {
  const text = 'x</script><script>doNotRun()</script><img src="invalid" onerror="oops"> & مكتب'
  for (const arabic of [true, false]) {
    const html = htmlDashboard({ report: { objective: text, reasons:[text] } }, arabic)
    assert.match(html, arabic ? /lang="ar" dir="rtl"/ : /lang="en" dir="ltr"/)
    assert.equal(snapshot(html).report.objective, text)
    assert.equal(html.match(/<script\b/g).length, 2)
    assert.doesNotMatch(html, /<img|<script src|<link |unsafe-inline|unsafe-eval|\.innerHTML|\.insertAdjacentHTML/)
    const style = html.match(/<style>([\s\S]+?)<\/style>/)[1]
    const script = html.match(/<script>([\s\S]+?)<\/script>/)[1]
    assert.ok(html.includes("script-src 'sha256-" + hash(script) + "'"))
    assert.ok(html.includes("style-src 'sha256-" + hash(style) + "'"))
  }
})

test('a single snapshot suffices and malformed or linked files fail without emitting HTML', t => {
  const { base, run, put, render } = fixture(t)
  assert.throws(() => readDashboard(run))
  put('board', { tasks:[] })
  assert.deepEqual(snapshot(render().stdout), { board:{ tasks:[] } })
  put('memory', { fresh:'WRONG_TYPE' })
  assert.throws(() => readDashboard(run))
  put('memory', { fresh:[] })
  writeFileSync(join(run, 'graph.json'), 'sensitive-broken-input')
  const bad = render()
  assert.equal(bad.status, 2)
  assert.equal(bad.stdout, '')
  assert.doesNotMatch(bad.stderr, /sensitive-broken-input/)
  put('graph', { edges: [], nodes:[] })
  writeFileSync(join(base, 'outside.json'), '{}')
  linkSync(join(base, 'outside.json'), join(run, 'team.json'))
  assert.throws(() => readDashboard(run), /unlinked/)
  assert.equal(render('--wrong').status, 2)
})
