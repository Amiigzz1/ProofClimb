// This adapter only belongs to the synthetic files created by demo.mjs.
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

export default function execute({ task, writes }) {
  const load = createRequire(resolve('app.cjs'))
  if (writes.length) {
    const file = writes[0]
    const original = readFileSync(file, 'utf8')
    writeFileSync(file, task === 'route' ? original.replace('row.issued', 'row.current') :
      original.replace('row.current', 'row.issued'))
  }
  const member = { issued:'East', current:'West' }
  const probe = task === 'handoff' ? load('./app.cjs') : load('./' + writes[0])
  const actual = probe(member)
  return { summary:'Ran ' + task + ' after moving a reader from East to West.',
    observations:[{ id:'destination', layer:'execution', actual }] }
}
