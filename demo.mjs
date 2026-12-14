#!/usr/bin/env node
// Run the study once. The terminal and dashboard share its evidence.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { htmlDashboard } from './skills/proofclimb/scripts/dashboard.mjs'

const args = process.argv.slice(2)
const arabic = args.includes('--ar')
const tr = (en, ar) => arabic ? ar : en
const help = [
  'node demo.mjs [--ar] [--out FILE] [--help]',
  tr('Run the library example offline and save a temporary HTML dashboard.',
    'شغّل مثال المكتبة دون اتصال واحفظ لوحة النتائج في ملف HTML مؤقت.'),
  tr('  --ar        Use Arabic in the terminal and dashboard.',
    '  --ar        اعرض النتائج واللوحة بالعربية.'),
  tr('  --out FILE  Save to a new file in an existing directory.',
    '  --out FILE  احفظ اللوحة في ملف جديد داخل مجلد موجود.')
].join('\n')

function options() {
  const seen = new Set()
  let output
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]
    if (seen.has(flag) || !['--ar', '--out', '--help'].includes(flag)) return
    seen.add(flag)
    if (flag === '--out') {
      const file = args[++i]
      if (!file || file.startsWith('-')) return
      output = resolve(file)
    }
  }
  return { output, help: seen.has('--help') }
}

function story({ history, report, lab }) {
  const counts = phase => report.claims.filter(c => c[phase]).length + '/' + report.claims.length
  const bug = lab.mutations.results.find(m => m.id === 'rewritten-receipt' && m.status === 'killed')
  if (!bug?.path?.length) throw new Error(tr('Missing receipt counterexample.', 'لم تُسجّل حالة تكشف خطأ الإيصال.'))
  const steps = bug.path.join(arabic ? ' ← ' : ' → ')
  const caught = lab.mutations.killed + '/' + lab.mutations.results.length
  const lines = {
    baseline: tr(`Baseline · ${counts('before')} checks passed. The reminder went to the old desk.`,
      `البداية · نجح ${counts('before')} من الفحوص. وصل التذكير إلى الفرع القديم.`),
    reject: tr('Rejected · The first fix redirected the reminder but rewrote the receipt.',
      'رفض · صحّحت المحاولة الأولى وجهة التذكير لكنها غيّرت الإيصال.'),
    keep: tr(`Kept · ${counts('after')} checks passed. One reminder at the new desk, receipt intact.`,
      `قبول · نجح ${counts('after')} من الفحوص. وصل تذكير واحد إلى الفرع الجديد وبقي الإيصال كما هو.`)
  }
  return [
    tr('ProofClimb · Library transfer', 'ProofClimb · نقل عضوية المكتبة'),
    ...history.rounds.map(r => r.id + '  ' + lines[r.decision] + (r.decision === 'reject' ? '\n   ' + r.recovery : '')),
    '',
    tr(`Counterexample · Replay "${steps}". The first fix changes the receipt's ${bug.field}.`,
      `مثال مضاد · يكفي تنفيذ «${steps}» لتغيير جهة إصدار الإيصال (${bug.field}) في المحاولة الأولى.`),
    tr(`${lab.scenarios} scenarios · ${lab.transitions} steps · ${caught} planted bugs detected`,
      `${lab.scenarios} سيناريو · ${lab.transitions} خطوة · اكتُشف ${caught} من الأخطاء المزروعة`)
  ].join('\n')
}

function demo(output) {
  const study = fileURLToPath(new URL('./examples/study/demo.mjs', import.meta.url))
  const data = JSON.parse(execFileSync(process.execPath, [study, '--json', ...(arabic ? ['--ar'] : [])],
    { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }))
  const summary = story(data)
  const html = htmlDashboard(data, arabic)
  const file = output ?? join(mkdtempSync(join(tmpdir(), 'proofclimb-')), 'index.html')
  writeFileSync(file, html, { flag: 'wx', mode: 0o600 })
  console.log(summary + '\n\n' + tr('Open the local dashboard', 'افتح لوحة النتائج المحلية'))
  console.log(pathToFileURL(file).href)
}

const config = options()
if (!config) {
  console.error(help)
  process.exitCode = 2
} else if (config.help) {
  console.log(help)
} else {
  try {
    demo(config.output)
  } catch (error) {
    if (error.code === 'EEXIST') {
      console.error(tr('File already exists. Choose a new path with --out.', 'الملف موجود. اختر مسارًا جديدًا باستخدام --out.'))
    } else if (error.code === 'ENOENT' && error.path === config.output) {
      console.error(tr('Choose an existing directory for --out.', 'اختر مجلدًا موجودًا لمسار --out.'))
    } else console.error(error.message)
    process.exitCode = 1
  }
}
