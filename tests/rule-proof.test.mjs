import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const python = (process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'])
  .find(exe => spawnSync(exe, ['-I', '-B', '-c', 'import sys; sys.exit(sys.version_info < (3,9))'],
    { timeout: 10000 }).status === 0)

for (const suite of ['php_links', 'rule_proofs', 'rule_trials', 'php_values', 'constraints', 'rule_review', 'action_values']) {
  test('field rule evidence / ' + suite, { skip: python ? false : 'Requires Python 3.9+' }, () => {
    const path = fileURLToPath(new URL('./' + suite + '.py', import.meta.url))
    const result = spawnSync(python, ['-I', '-B', path], { encoding: 'utf8', timeout: 60000 })
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.match(result.stderr, /Ran [1-9]\d* tests/)
  })
}
