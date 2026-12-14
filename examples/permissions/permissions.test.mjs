import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluate } from './evaluate.mjs'
import { variants } from './site.mjs'

for (const [variant, control, decision] of [
  ['baseline', false, false],
  ['ui-only', true, false],
  ['candidate', true, true],
]) {
  test(`${variant} — author publishing changes while other behavior stays intact`, () => {
    assert.deepEqual(evaluate(variant), {
      'publish-control': control,
      'publish-decision': decision,
      'editor-publish': true,
      'site-scope': true,
      'draft-edit': true,
      'viewer-readonly': true,
    })
  })
}

test('a denial that writes a revision fails the policy check', t => {
  const apply = variants.candidate.apply
  t.mock.method(variants.candidate, 'apply', (actor, page, ...args) => {
    const allowed = apply(actor, page, ...args)
    if (!allowed) page.revision++
    return allowed
  })
  const checks = evaluate('candidate')
  assert.equal(checks['publish-control'], true)
  assert.equal(checks['publish-decision'], false)
})

test('an editor regression is visible even when author checks pass', t => {
  const controls = variants.candidate.controls
  t.mock.method(variants.candidate, 'controls', (actor, page) =>
    controls(actor, page).filter(action => action !== 'publish'))
  const checks = evaluate('candidate')
  assert.equal(checks['publish-control'], true)
  assert.equal(checks['publish-decision'], true)
  assert.equal(checks['editor-publish'], false)
})
