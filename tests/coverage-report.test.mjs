import test from 'node:test'
import assert from 'node:assert/strict'
import { htmlCoverage } from '../skills/proofclimb/scripts/coverage-report.mjs'

test('coverage report separates predictions and evidence in declared order, in both directions', () => {
  const order = ['first', 'second'].map(phase => ({ transition: 'move', actor: 'A', phase }))
  const data = {
    context: '<b>sample</b>', decision: 'pending', required: 4, covered: 2, order,
    relations: { current: { source: 'record.member', writer: 'move & follow', timing: 'current' } },
    surfaces: {
      inbox: { owner: 'showInbox', uses: ['current'], layer: 'execution' },
      count: { owner: 'countItems', uses: ['current'], layer: 'state' }
    },
    cells: [
      { ...order[1], surface: 'inbox', layer: 'execution', value: false, files: ['result.json'] },
      { ...order[1], surface: 'count', layer: 'state', value: 0, files: ['result.json'] }
    ],
    gaps: [
      { ...order[0], surface: 'inbox', layer: 'execution', reason: 'wrong layer',
        signals: [{ layer: 'model', value: '10، 11', file: 'predictions.json' }] },
      { ...order[0], surface: 'count', layer: 'state', reason: 'missing', signals: [] }
    ],
    questions: ['Whose record?'], outstanding: ['<script>untrusted</script>']
  }
  for (const arabic of [false, true]) {
    const html = htmlCoverage(data, arabic)
    assert.ok(html.indexOf('>first<') < html.indexOf('>second<'))
    assert.equal(html.match(/<td class="measured">/g).length, 2)
    assert.equal(html.match(/<td class="pending">/g).length, 2)
    assert.match(html, arabic ? /lang="ar" dir="rtl"/ : /lang="en" dir="ltr"/)
    assert.match(html, arabic ? /10، 11<\/bdi><small>محاكاة/ : /10، 11<\/bdi><small>Prediction/)
    assert.match(html, arabic ? /<span>لا<small>/ : /<span>No<small>/)
    assert.match(html, /<bdi>0<\/bdi><small>/)
    assert.match(html, /predictions\.json/)
    assert.match(html, /Whose record\?/)
    assert.match(html, /move &amp; follow/)
    assert.match(html, /&lt;script&gt;untrusted/)
    assert.doesNotMatch(html, /<script|<b>sample|https?:\/\//)
  }
})
