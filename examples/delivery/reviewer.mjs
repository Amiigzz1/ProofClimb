// An independent process checks another transfer, an unchanged control and the shared case.
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
export default function review({ task }) {
  const file = { route:'route', receipt:'receipt', handoff:'app' }[task]
  const handle = createRequire(resolve('probe.cjs'))('./' + file + '.cjs')
  const expected = ({ issued, current }) =>
    file === 'app' ? [current, issued] : file === 'receipt' ? issued : current
  for (const row of [{ issued:'A', current:'B' }, { issued:'C', current:'C' }]) {
    assert.deepEqual(handle(Object.freeze(row)), expected(row))
  }
  return { summary:'Replayed a separate transfer and an unchanged control.',
    observations:[{ id:'destination', layer:'execution', actual:handle({ issued:'East', current:'West' }) }] }
}
