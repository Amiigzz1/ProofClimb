import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const cli = fileURLToPath(new URL('../demo.mjs', import.meta.url))
function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'proofclimb demo '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cwd = join(root, 'caller'), temp = join(root, 'temp')
  mkdirSync(cwd)
  mkdirSync(temp)
  const env = { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp }
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: 'utf8' })
  return { cwd, temp, run }
}

test('first run prints evidence from its temporary dashboard and leaves the caller untouched', t => {
  const { cwd, temp, run } = setup(t)
  const result = run()
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(readdirSync(cwd), [])
  const file = fileURLToPath(result.stdout.trim().split(/\r?\n/).at(-1))
  assert.equal(dirname(dirname(file)), temp)
  const html = readFileSync(file, 'utf8')
  assert.match(html, /<html lang="en" dir="ltr">/)
  const { history, report, lab } = JSON.parse(html.match(/id="snapshot">(.+?)<\/script>/)[1])
  assert.deepEqual(history.rounds.map(r => r.decision), ['baseline', 'reject', 'keep'])
  assert.match(result.stdout, /Baseline.*2\/3[\s\S]*Rejected[\s\S]*Kept.*3\/3/)
  assert.ok(result.stdout.includes(history.rounds[1].recovery))
  assert.equal(report.decision, 'complete')
  const bug = lab.mutations.results.find(m => m.id === 'rewritten-receipt')
  assert.match(result.stdout, /Counterexample/)
  assert.ok(result.stdout.includes(bug.path.join(' → ')))
  assert.ok(result.stdout.includes(bug.field))
  assert.ok(result.stdout.includes(lab.scenarios + ' scenarios'))
  assert.ok(result.stdout.includes(lab.transitions + ' steps'))
})

test('Arabic run saves to the requested path and prints an encoded file URL', t => {
  const { cwd, temp, run } = setup(t)
  const name = 'تجربة #1.html', file = join(cwd, name)
  const result = run('--out', name, '--ar')
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /البداية[\s\S]*رفض[\s\S]*قبول[\s\S]*مثال مضاد/)
  assert.equal(result.stdout.trim().split(/\r?\n/).at(-1), pathToFileURL(file).href)
  assert.match(readFileSync(file, 'utf8'), /<html lang="ar" dir="rtl">/)
  assert.deepEqual(readdirSync(temp), [])
})

test('help and argument errors produce no output files, and --out never replaces a file', t => {
  const { cwd, temp, run } = setup(t)
  const help = run('--ar', '--help')
  assert.equal(help.status, 0)
  assert.match(help.stdout, /بالعربية/)
  for (const args of [['--bad'], ['--out'], ['--out', '--ar'], ['--out', 'x', '--out', 'y']]) {
    const result = run(...args)
    assert.equal(result.status, 2)
    assert.match(result.stderr, /node demo\.mjs/)
  }
  assert.deepEqual(readdirSync(cwd), [])
  const file = join(cwd, 'existing.html')
  writeFileSync(file, 'local edits')
  const result = run('--out', file)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /already exists/)
  assert.equal(readFileSync(file, 'utf8'), 'local edits')
  assert.deepEqual(readdirSync(temp), [])
})
