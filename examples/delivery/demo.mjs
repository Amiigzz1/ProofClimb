// Execute only on the bundled synthetic example with a temporary, isolated skill home.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { atlas } from '../../skills/proofclimb/scripts/atlas.mjs'
import { mission } from '../../skills/proofclimb/scripts/mission.mjs'
import { fleet } from '../../skills/proofclimb/scripts/fleet.mjs'
import { review } from '../../skills/proofclimb/scripts/review.mjs'
import { journal } from '../../skills/proofclimb/scripts/journal.mjs'
import { htmlDashboard } from '../../skills/proofclimb/scripts/dashboard.mjs'

const [lang, output] = process.argv.slice(2)
if (lang && !['--ar','--en'].includes(lang)) throw new Error('Use demo.mjs [--ar|--en [NEW.html]]')
const text = (en, ar) => lang === '--ar' ? ar : en
const home = mkdtempSync(join(tmpdir(),'proofclimb-delivery-'))
const app = join(home,'app'), run = join(home,'run'), tools = join(home,'workers')
const cache = join(home,'index'), notes = join(home,'notes')
process.env.CODEX_HOME = home
const step = (op, ...args) => mission(op,app,run,...args)
try {
  for (const dir of [app,run,tools,notes]) mkdirSync(dir)
  const write = (name, source) => writeFileSync(join(app,name),source)
  write('route.cjs','module.exports = row => row.issued\n')
  write('receipt.cjs','module.exports = row => row.current\n')
  write('app.cjs','const send = require("./route.cjs")\nconst print = require("./receipt.cjs")\nmodule.exports = row => [send(row), print(row)]\n')
  const first = atlas('build',app,cache)
  const tasks = []
  for (const [id, expect, accept] of [
    ['route','West',text('The current desk receives the reminder.','التذكير يوصل للفرع الحالي بعد النقل.')],
    ['receipt','East',text('The original desk keeps the receipt.','إيصال الاستعارة يفضل باسم الفرع الأصلي.')],
    ['handoff',['West','East'],text('Run the complete app with a transfer and an unchanged control.','اختبر التطبيق بعد النقل ومع عضو فضل في نفس الفرع.')]
  ]) {
    const last = id === 'handoff'
    const names = [id + '-author', id + '-reviewer']
    for (const [i, file] of ['author','reviewer'].entries()) {
      const source = fileURLToPath(new URL('./' + file + '.mjs', import.meta.url))
      writeFileSync(join(tools,names[i]+'.mjs'), readFileSync(source))
    }
    const pins = await fleet('pins',tools)
    const gate = { author:names[0], reviewers:[names[1]],
      programs:Object.fromEntries(names.map(name => [name,pins[name]])),
      checks:[{ id:'destination', layer:'execution', expect }] }
    tasks.push({ id, kind:last ? 'verify' : 'implement', accept, gate,
      ...(last ? {after:['route','receipt']} : {reads:[id + '.cjs'],writes:[id + '.cjs']}) })
  }
  writeFileSync(join(run,'tasks.json'), JSON.stringify({ objective:text('A reminder moves. The receipt stays.',
    'نقل عضوية المكتبة مع الحفاظ على الإيصال القديم'), inputs:['app.cjs'], tasks }))
  const draft = step('init', ...(lang === '--ar' ? ['--ar'] : []))
  assert.equal(draft.status,'awaiting_approval')
  step('approve', draft.planHash, 'Bundled synthetic demo only')
  const trial = await fleet('simulate',app,run,tools)
  assert.equal(trial.decision,'simulated')
  assert.equal(atlas('status',app,cache).revision,first.revision)
  const patch = await fleet('run',app,run,tools,'--limit','2')
  assert.deepEqual(patch.done,['route','receipt'])
  assert.equal(review(app,run,cache).graph.stale,true)
  const fresh = atlas('build',app,cache)
  assert.equal(fresh.parsed,2)
  assert.equal(mission('resume',app).active,'handoff')
  const finish = await fleet('run',app,run,tools)
  assert.equal(finish.decision,'complete')
  const result = review(app,run,cache)
  assert.equal(result.decision,'declared-checks-matched')
  const lessons = journal('suggest',app,notes,'demo',run)
  if (output) writeFileSync(output,htmlDashboard({board:step('status')},lang === '--ar'),{flag:'wx'})
  console.log(JSON.stringify({ simulation:trial.decision, parallel:trial.waves[0].length, parsed:fresh.parsed,
    reused:fresh.reused, completed:finish.done, matched:result.evidence.matched,
    lessonProposals:lessons.entries.length, scope:'Synthetic JavaScript application' },null,2))
} finally { rmSync(home,{recursive:true,force:true}) }
