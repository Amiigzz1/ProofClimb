import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const python = (process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'])
  .find(exe => spawnSync(exe, ['-I', '-B', '-c', 'import sys; sys.exit(sys.version_info < (3,9))'],
    { timeout: 10000 }).status === 0)
const opts = { skip: python ? false : 'Requires Python 3.9+' }
for (const suite of ['knowledge', 'knowledge_code', 'knowledge_read', 'knowledge_media']) {
  test('knowledge graph / ' + suite, opts, () => {
    const path = fileURLToPath(new URL('./' + suite + '.py', import.meta.url))
    const result = spawnSync(python, ['-I', '-B', path], { encoding: 'utf8', timeout: 90000 })
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.match(result.stderr, /Ran [1-9]\d* tests/)
  })
}
test('knowledge graph / command routing', opts, () => {
  const cli = fileURLToPath(new URL('../skills/proofclimb/scripts/hc.mjs', import.meta.url))
  const r = spawnSync(process.execPath, [cli, 'knowledge', '--help'], {encoding:'utf8'})
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /explore/)
})
