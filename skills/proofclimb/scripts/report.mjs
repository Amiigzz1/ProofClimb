// Render a self-contained report from verified records. Never embed evidence contents or load external assets.
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
const code = value => '<code dir="ltr">' + escape(value) + '</code>'

export function htmlReport(data, arabic) {
  const tr = (en, ar) => arabic ? ar : en
  const labels = {
    goal: tr('Goal', 'هدف'), guard: tr('Control', 'سلوك محفوظ'),
    source: tr('Source', 'الكود'), state: tr('State', 'البيانات'), execution: tr('Execution', 'التنفيذ'),
    config: tr('Configuration', 'الإعدادات'), ui: tr('Interface', 'الواجهة'), artifact: tr('Artifact', 'الملف الناتج'),
    done: tr('Done', 'مكتملة'), ready: tr('Ready', 'جاهزة'), blocked: tr('Blocked', 'متوقفة'),
    added: tr('Added', 'إضافة'), removed: tr('Removed', 'حذف'), modified: tr('Modified', 'تعديل'),
    discover: tr('Discovery', 'بحث'), implement: tr('Implementation', 'تنفيذ'), verify: tr('Verification', 'تحقق')
  }
  const complete = data.decision === 'complete'
  const badge = (text, ok) => `<span class="badge ${ok ? 'good' : 'warn'}">${text}</span>`
  const verdict = ok => badge(ok ? tr('Pass', 'نجح') : tr('Fail', 'فشل'), ok)
  const files = paths => paths.map(code).join(' · ')
  const before = tr('Baseline', 'البداية')
  const after = tr('Kept', 'النسخة المقبولة')
  const title = tr('Verification report', 'تقرير التحقق')
  const count = key => data.claims.filter(c => c[key]).length + ' / ' + data.claims.length
  const checks = data.claims.map(c => `<details class="check">
    <summary class="grid"><span><bdi>${escape(c.check)}</bdi><small>${labels[c.role]} · ${labels[c.layer]}</small></span>
      ${verdict(c.before)}${verdict(c.after)}</summary>
    <div class="extra"><div>${before} · ${files(c.baselineFiles)}</div><div>${after} · ${files(c.keptFiles)}</div></div>
  </details>`).join('')
  const tasks = data.tasks.map(t => `<details><summary><span>${code(t.id)}<small>${labels[t.kind]}</small></span>
    ${badge(labels[t.state], t.state === 'done')}</summary>
    <div class="extra"><p dir="auto">${escape(t.accept)}</p>
    ${t.after.length ? tr('After', 'بعد') + ' · ' + files(t.after) : ''}
    ${t.writes.length ? '<div>' + files(t.writes) + '</div>' : ''}
    ${t.reasons.map(r => '<p dir="auto">' + escape(r) + '</p>').join('')}</div></details>`).join('')
  return `<!doctype html>
<html lang="${tr('en','ar')}" dir="${tr('ltr','rtl')}">
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>ProofClimb · ${title}</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f4f6f5;color:#162d2a;font:16px/1.55 "Segoe UI",Tahoma,sans-serif}
main{max-width:1120px;margin:auto;padding:30px 4% 36px}nav,summary,.row{display:flex;align-items:center;justify-content:space-between;gap:14px}
nav{padding-bottom:22px}strong{font-size:22px;letter-spacing:-.7px}strong:before{content:"◢";color:#0c8062;margin-right:7px}
.top{background:#123e37;color:#fff;border-radius:16px;padding:26px 32px;display:flex;align-items:center;justify-content:space-between;gap:24px}
h1,h2,p{margin:0}h1{font-size:28px;line-height:1.35}h2{font-size:19px;margin-bottom:14px}
.top p{max-width:610px;margin-top:10px;color:#d5ebe6;overflow-wrap:anywhere}
.stats{display:flex;gap:20px;text-align:center;white-space:nowrap}.stats b{font-size:25px;display:block;direction:ltr}
.stats span{font-size:13px;color:#cce6dd}.columns{display:grid;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr);gap:20px;margin-top:20px}
section{background:white;border-radius:14px;padding:22px;border:1px solid #dee6e3;margin-bottom:16px}
.badge{font-weight:600;border-radius:7px;padding:3px 12px;font-size:14px;white-space:nowrap;justify-self:center}
.good{background:#dff4e8;color:#145c45}.warn{background:#fff0dc;color:#8e4417}
.grid{display:grid;grid-template-columns:minmax(0,1fr) 20% 22%;align-items:center;gap:6px}
.head,small,footer,.extra{color:#536965;font-size:14px}.head{text-align:center;padding-bottom:10px}.head span:first-child{text-align:start}
details,.row{border-top:1px solid #e2e9e7}summary,.row{padding:13px 0;overflow-wrap:anywhere}
summary{cursor:pointer;list-style:none;font-weight:600}summary::-webkit-details-marker{display:none}
summary:hover,summary:focus-visible{color:#087859;background:#f6fbf9}summary>span:first-child{position:relative;padding-inline-start:23px;min-width:0}
summary>span:first-child:before{content:"+";position:absolute;inset-inline-start:1px;color:#177256;font-size:18px}
details[open] summary>span:first-child:before{content:"−"}small{display:block;font-weight:400}
code{font:14px/1.45 Consolas,monospace;overflow-wrap:anywhere;unicode-bidi:isolate}.extra{background:#f4f7f6;border-radius:8px;padding:12px;margin-bottom:12px;overflow-wrap:anywhere}
.extra p{margin:3px 0 8px}.reason{padding:12px;border-inline-start:4px solid #d18a31;background:#fff3e1;overflow-wrap:anywhere}
footer{padding:0 4px}footer code{font-size:12px}footer p{margin:6px 0}
@media(max-width:830px){.columns{display:block}.top{display:block}.stats{margin-top:20px;justify-content:space-around}}
@media(max-width:520px){main{padding:16px 10px}section,.top{padding:16px 12px}.badge{padding:3px 7px;font-size:13px}
h1{font-size:23px}.grid{grid-template-columns:minmax(0,1fr) 19% 23%}.head{font-size:12px}.grid bdi{font-size:14px}.stats{gap:6px}}
@media print{body{background:white}main{padding:0}details{break-inside:avoid}*{print-color-adjust:exact}}
</style>
<main>
<nav><strong dir="ltr">ProofClimb</strong>${badge(complete ? tr('Complete','مكتمل') : tr('Pending','معلّق'), complete)}</nav>
<div class="top"><div><h1>${title}</h1><p dir="auto">${escape(data.objective)}</p></div>
<div class="stats"><span>${before}<b>${count('before')}</b></span><span>${after}<b>${count('after')}</b></span>
<span>${tr('Tasks','المهام')}<b>${data.done.length} / ${data.tasks.length}</b></span></div></div>
${data.reasons.map(r => '<p class="reason" dir="auto">' + escape(r) + '</p>').join('')}
${data.coverage ? '<p>' + tr('Recorded relationship cases', 'حالات العلاقات المسجّلة') + ' · ' + data.coverage.covered + ' / ' + data.coverage.required + '</p>' : ''}
<div class="columns"><div><section><h2>${tr('Evidence by check','الأدلة حسب الفحص')}</h2>
<div class="grid head"><span>${tr('Open a check for file names','افتح الفحص لعرض ملفات الدليل')}</span><span>${before}</span><span>${after}</span></div>
${checks}</section></div><div><section><h2>${tr('Task plan','خطة المهام')}</h2>${tasks}</section>
<section><h2>${tr('Scoped changes','التغييرات داخل النطاق')}</h2>
${data.changes.map(c => '<div class="row">' + code(c.file) + '<small>' + labels[c.change] + '</small></div>').join('') || tr('No changes','لا توجد تغييرات')}</section>
</div></div>
<footer><p>${tr('Kept round','الجولة المقبولة')} ${escape(data.kept)} · ${code(data.keptRevision.slice(0,12))} · ${tr('Current','الحالية')} ${code(data.currentRevision.slice(0,12))}</p>
${tr('Results cover the recorded checks and selected files only. Evidence stays in the private run directory.',
'النتائج تخص الفحوص المسجّلة والملفات المختارة فقط. ملفات الأدلة محفوظة في مجلد التجربة الخاص.')}</footer>
</main></html>`
}
