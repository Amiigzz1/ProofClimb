// A self-contained snapshot. Only show observations and paths supplied by the local ledger.
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
const text = value => '<bdi>' + escape(value) + '</bdi>'
const key = ({ transition, phase, actor, surface }) => JSON.stringify([transition, phase, actor, surface])

export function htmlCoverage(data, arabic = false) {
  const tr = (en, ar) => arabic ? ar : en
  const labels = new Map(Object.entries({
    source: tr('Source', 'الكود'), config: tr('Configuration', 'الإعدادات'), ui: tr('Interface', 'الواجهة'),
    execution: tr('Execution', 'التنفيذ'), state: tr('State', 'البيانات'), artifact: tr('Artifact', 'الملف الناتج'),
    model: tr('Prediction', 'محاكاة'), conflict: tr('Conflicting evidence', 'تضارب الأدلة'),
    missing: tr('Missing', 'دليل مفقود'), inconclusive: tr('Inconclusive', 'غير محسوم'),
    'wrong layer': tr('Required evidence missing', 'الدليل المطلوب غير متوفر')
  }))
  const label = name => labels.get(name) ?? text(name)
  const value = v => v === true ? tr('Yes', 'نعم') : v === false ? tr('No', 'لا') : text(v)
  const surfaces = Object.entries(data.surfaces)
  const lookup = new Map([...data.cells, ...data.gaps].map(c => [key(c), c]))
  const models = data.gaps.filter(g => g.signals?.some(s => s.layer === 'model' && s.value !== null)).length
  const title = tr('Relationship coverage', 'تغطية العلاقات')
  const covered = data.decision === 'covered'

  function cell(c) {
    const signals = c.signals ?? []
    const files = [...new Set(c.files ?? signals.map(s => s.file).filter(Boolean))]
    const pending = c.reason !== undefined
    const hints = signals.filter(s => s.value !== null).map(s =>
      `<span>${value(s.value)}<small>${label(s.layer)}</small></span>`).join('')
    const content = pending
      ? hints + (hints && c.reason === 'wrong layer' ? '' : `<small>${label(c.reason)}</small>`)
      : `<span>${value(c.value)}<small>${label(c.layer)}</small></span>`
    const body = files.length
      ? `<details><summary>${content}</summary>${files.map(f => '<code dir="ltr">' + escape(f) + '</code>').join('')}</details>`
      : content
    return `<td class="${pending ? 'pending' : 'measured'}">${body}</td>`
  }

  const groups = new Map()
  for (const { transition, phase, actor } of data.order) {
    if (!groups.has(transition)) groups.set(transition, new Map())
    const phases = groups.get(transition)
    if (!phases.has(phase)) phases.set(phase, new Set())
    phases.get(phase).add(actor)
  }
  const tables = [...groups].map(([transition, phases]) => `<section>
    <h2>${text(transition)}</h2>
    <div class="scroll" tabindex="0"><table aria-label="${escape(transition)}">
    <thead><tr><th scope="col">${tr('Phase', 'المرحلة')}</th><th scope="col">${tr('Observer', 'الطرف')}</th>
    ${surfaces.map(([name, s]) => `<th scope="col">${text(name)}<small>${tr('Required', 'المطلوب')} · ${label(s.layer)}</small></th>`).join('')}</tr></thead>
    ${[...phases].map(([phase, actors]) => `<tbody>${[...actors].map((actor, i) => `<tr>
      ${i ? '' : `<th scope="rowgroup" rowspan="${actors.size}">${text(phase)}</th>`}
      <th scope="row">${text(actor)}</th>
      ${surfaces.map(([surface]) => cell(lookup.get(key({ transition, phase, actor, surface })))).join('')}
    </tr>`).join('')}</tbody>`).join('')}</table></div></section>`).join('')
  const items = (heading, list) => !list.length ? '' : `<details open><summary>${heading} · ${list.length}</summary>
    <ul>${list.map(item => '<li>' + text(item) + '</li>').join('')}</ul></details>`
  const relations = Object.entries(data.relations)
  const statistic = (name, number) => `<span>${name}<b dir="ltr">${escape(number)}</b></span>`
  return `<!doctype html>
<html lang="${tr('en', 'ar')}" dir="${tr('ltr', 'rtl')}">
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ProofClimb · ${title}</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f4f6f5;color:#162d2a;font:16px/1.55 "Segoe UI",Tahoma,sans-serif}
main{max-width:1160px;padding:28px 4%;margin:auto;overflow-wrap:anywhere}
nav,header,.stats{display:flex;align-items:center;justify-content:space-between;gap:18px}
nav{margin-bottom:20px}strong{font-size:22px;letter-spacing:-.7px}strong:before{content:"◢";color:#0c8062;margin-right:7px}
header{background:#123e37;color:#fff;padding:24px 28px;border-radius:16px}
h1,h2,p{margin:0}h1{font-size:26px}h2{font-size:19px;margin-bottom:14px}header p{color:#d5ebe6;margin-top:6px}
.stats{color:#d5ebe6;font-size:14px;text-align:center;white-space:nowrap}.stats b{display:block;color:white;font-size:24px}
section{margin-top:16px;background:white;padding:20px;border:1px solid #dde6e2;border-radius:14px}
.scroll{overflow-x:auto}table{width:100%;border-collapse:collapse;text-align:center;font-variant-numeric:tabular-nums}
td,th{padding:10px;min-width:125px;max-width:240px;border-block-end:1px solid #e1e9e7}
th{background:#f5f8f7}th[scope=row]{background:white;min-width:78px}th[scope=rowgroup]{text-align:start;min-width:155px}
tbody+tbody{border-top:2px solid #cbdad5}td span{display:inline-block;padding:3px 6px;font-weight:600;vertical-align:middle}
small,code{display:block;font-size:13px;font-weight:400}small,footer,code{color:#516963}code{margin-top:6px}
.pending,.notice{color:#884416;background:#fff5e8}.pending small{color:#945225}.measured{color:#14624e}
nav span{font-size:14px;padding:4px 12px;border-radius:7px;font-weight:600}nav .measured{background:#ddf4eb}
.notice{border-inline-start:3px solid #c67c2d;padding:10px 14px;margin-top:16px}
summary{cursor:pointer;font-weight:600}summary:hover,summary:focus-visible{text-decoration:underline}
section>details+details{border-top:1px solid #dde6e2;margin-top:12px;padding-top:12px}
ul{margin:10px 0 0;padding-inline-start:23px}li+li{margin-top:9px}
footer,.guide{font-size:14px;margin:14px 3px;color:#516963}
@media(max-width:850px){header{display:block}.stats{margin-top:16px;justify-content:space-around}}
@media(max-width:520px){main{padding:14px 10px}header,section{padding:14px 11px}.stats{gap:6px;font-size:12px}h1{font-size:22px}
th[scope=rowgroup]{min-width:105px}th[scope=row]{min-width:65px}td,th{padding:7px;min-width:112px}}
@media print{body{background:white}main{padding:0}.scroll{overflow:visible}td,th,th[scope=rowgroup]{min-width:0}tr{break-inside:avoid}*{print-color-adjust:exact}}
</style>
<main>
<nav><strong dir="ltr">ProofClimb</strong><span class="${covered ? 'measured' : 'pending'}">${covered ? tr('Covered', 'مكتمل ضمن النطاق') : tr('Pending', 'معلّق')}</span></nav>
<header><div><h1>${title}</h1><p>${text(data.context)}</p></div><div class="stats">
${statistic(tr('Covered', 'مستوفى'), data.covered + ' / ' + data.required)}
${statistic(tr('Evidence gaps', 'أدلة ناقصة'), data.gaps.length)}
${statistic(tr('With predictions', 'بها محاكاة'), models)}</div></header>
${models ? `<p class="notice">${tr('Predictions describe what may happen. Those cells remain open until the required evidence is recorded.',
  'المحاكاة توضّح النتيجة المتوقعة. تظل الخانات المبنية عليها معلّقة لحين تسجيل الدليل المطلوب.')}</p>` : ''}
<p class="guide">${tr('Expand a value to see evidence paths. Scroll wide tables sideways.', 'افتح القيمة لعرض مسارات الأدلة. مرّر الجدول أفقيًا لرؤية بقية الأعمدة.')}</p>
${tables}
${data.questions.length || data.outstanding.length ? `<section>${items(tr('Open questions', 'أسئلة مفتوحة'), data.questions)}${items(tr('Further investigation', 'نقاط تحتاج مراجعة'), data.outstanding)}</section>` : ''}
<section><details><summary>${tr('Relationships', 'العلاقات')} · ${relations.length}</summary><ul>
${relations.map(([name, r]) => `<li><b>${text(name)}</b> · ${text(r.source)}<small>${tr('Written by', 'مصدر التسجيل')} · ${text(r.writer)} · ${text(r.timing)}</small></li>`).join('')}
</ul></details><details><summary>${tr('Decision owners', 'مصادر القرار')} · ${surfaces.length}</summary><ul>
${surfaces.map(([name, s]) => `<li><b>${text(name)}</b> · ${text(s.owner)}<small>${tr('Uses', 'يعتمد على')} · ${s.uses.map(text).join(' · ')}</small></li>`).join('')}
</ul></details></section>
<footer>${tr('Coverage applies only to the declared cases. Different results across views may reflect different rules.',
  'التغطية تخص الحالات المحددة فقط. اختلاف النتائج بين الشاشات قد يرجع لاختلاف القواعد.')}</footer>
</main></html>`
}
