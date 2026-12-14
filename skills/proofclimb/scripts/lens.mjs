import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { digest, locations, need, readIndex, scanAtlas } from './atlas-scan.mjs'
import { tests } from './research.mjs'

const usage = 'lens ROOT STORE FILE [--depth N] [--limit N] [--bytes N] [--cursor TOKEN] [--html|--html-ar]'
function options(args) {
  const parsed = { depth: 6, bytes: 65536, limit: 100, cursor: '', html: '' }
  const bounds = { depth: [1, 64], limit: [1, 10000], bytes: [4096, 4194304] }
  const seen = new Set()
  while (args.length) {
    const flag = args.shift()
    if (flag === '--html' || flag === '--html-ar') {
      need(!parsed.html, usage)
      parsed.html = flag === '--html-ar' ? 'ar' : 'en'
      continue
    }
    need(/^--(?:depth|limit|bytes|cursor)$/.test(flag) && !seen.has(flag), usage)
    seen.add(flag)
    const value = args.shift(), key = flag.slice(2)
    if (key === 'cursor') {
      need(/^[1-9]\d{0,5}\.[a-f0-9]{64}$/.test(value), 'Invalid lens cursor')
      parsed.cursor = value
      continue
    }
    const [min, max] = bounds[key]
    need(/^[1-9]\d*$/.test(value) && Number(value) >= min && Number(value) <= max, usage)
    parsed[key] = Number(value)
  }
  return parsed
}

// Link a file only once to its nearest known parent. Keep the actual source reference,
// preferring a call over a generic import when both hit that same parent.
function readers(files, origin, depth) {
  const incoming = new Map()
  for (const row of files) {
    for (const ref of row.refs) {
      if (!ref.to || ref.to === row.file) continue
      if (!incoming.has(ref.to)) incoming.set(ref.to, [])
      incoming.get(ref.to).push({ row, ref })
    }
  }
  const first = { row: origin, depth: 0 }
  const seen = new Map([[origin.file, first]])
  const queue = [first]
  let depthLimited = false
  const strength = r => (r.kind === 'calls' ? 2 : 0) + (r.definition ? 1 : 0)
  for (const parent of queue) {
    for (const item of incoming.get(parent.row.file) ?? []) {
      const { row, ref } = item
      const found = seen.get(row.file)
      if (found) {
        if (found.parent === parent) {
          found.sites++
          if (strength(ref) > strength(found.ref)) found.ref = ref
        }
        continue
      }
      if (parent.depth === depth) { depthLimited = true; continue }
      const record = { row, ref, parent, sites: 1, depth: parent.depth + 1 }
      seen.set(row.file, record)
      queue.push(record)
    }
  }
  return { list: queue.slice(1), depthLimited }
}

function pathRecord(entry) {
  const hops = []
  for (let edge = entry; edge.parent; edge = edge.parent) {
    const { row, ref, parent, sites } = edge
    hops.push({
      file: row.file, hash: row.hash, parser: row.parser, line: ref.line,
      relation: ref.kind, name: ref.name, scope: ref.scope, member: ref.member,
      to: parent.row.file, definition: ref.definition, sites
    })
  }
  return { file: entry.row.file, kind: tests.test(entry.row.file) ? 'test' : 'reader', depth: entry.depth, hops }
}

const bytes = value => Buffer.byteLength(JSON.stringify(value, null, 2), 'utf8')

// Measure the CLI's two-space JSON including its final newline. A complete path
// always travels with the evidence for every hop, even across page boundaries.
function paginate(summary, list, fingerprint, params) {
  const token = n => n + '.' + digest(fingerprint + '/' + n)
  const start = params.cursor ? Number(params.cursor.split('.')[0]) : 0
  need(!params.cursor || (token(start) === params.cursor && start < list.length),
    'Cursor does not match this index, file or depth. Start again without --cursor.')
  const paths = []
  const envelope = end => ({
    ...summary, offset: start, total: list.length, shown: end - start,
    next: end < list.length ? token(end) : null,
    incomplete: summary.graphGaps || summary.depthLimited || start > 0 || end < list.length,
    paths: []
  })
  let report = envelope(start), cost = 0
  for (let i = start; i < list.length && paths.length < params.limit; i++) {
    const record = pathRecord(list[i])
    const lines = JSON.stringify(record, null, 2).split('\n')
    // The empty [] in the envelope expands to [\n    <record>,\n    <record>\n  ].
    const added = Buffer.byteLength(lines.join('\n')) + 4 * lines.length + (paths.length ? 2 : 4)
    const next = envelope(i + 1)
    if (bytes(next) + 1 + cost + added > params.bytes) {
      need(paths.length, 'Next complete path exceeds --bytes. Increase the byte budget or narrow the scope.')
      break
    }
    report = next
    cost += added
    paths.push(record)
  }
  report.paths = paths
  need(bytes(report) + 1 <= params.bytes, 'Page exceeds --bytes. Increase the byte budget.')
  return report
}

export function lens(root, store, file, ...args) {
  need(root && store && typeof file === 'string' && file.trim() && !/[\x00-\x1f]/.test(file), usage)
  const params = options(args)
  const target = posix.normalize(file.replaceAll('\\', '/'))
  const loc = locations(root, store, false)
  const snapshot = readIndex(loc.store, loc.identity, true)
  const { revision, skipped, reached, counts, files } = snapshot
  const current = scanAtlas(loc.root, snapshot.limits, () => {})
  need(revision === current.revision && JSON.stringify([skipped, reached]) === JSON.stringify([current.skipped, current.reached]),
    'Stale atlas. Rebuild and start from the first page.')
  const origin = files.find(row => row.file === target)
  need(origin, 'File not present in this atlas')
  // Even unchanged source can get a new parser or record budget. Bind to the
  // entire graph, root, query and path-selection version, not just file hashes.
  const fingerprint = digest(JSON.stringify(['lens-1', snapshot, target, params.depth]))
  const { list, depthLimited } = readers(files, origin, params.depth)
  const graphGaps = !!(reached.length || Object.values(skipped).some(Boolean) ||
    counts.dynamic || counts.filtered || counts.ambiguous || counts.unresolved ||
    counts.truncatedFiles || counts.fallbacks || counts.parsers['path-only'] || counts.parsers.lexical)
  const report = paginate({
    mode: 'lens', target, revision, hash: origin.hash, parser: origin.parser,
    depth: params.depth, depthLimited, graphGaps, skipped, reached, counts,
    exhaustive: false, scope: 'One shortest static path per reachable reader. Verify shared data, dynamic dispatch and execution separately.'
  }, list, fingerprint, params)
  return params.html ? render(report, params.html) : report
}

// Only graph metadata reaches the offline viewer. Render project names as text.
function viewer(report, lang) {
  const ar = lang === 'ar'
  const t = (en, arabic) => ar ? arabic : en
  const byId = id => document.getElementById(id)
  const el = (tag, text, cls) => {
    const node = document.createElement(tag)
    node.textContent = text
    if (cls) node.className = cls
    return node
  }
  const code = text => el('code', text)
  byId('file').textContent = report.target
  byId('revision').textContent = report.revision
  byId('hash').textContent = report.hash
  byId('parser').textContent = report.parser
  const first = report.total ? report.offset + 1 : 0
  byId('range').textContent = first + '–' + (report.offset + report.shown) + ' / ' + report.total
  const scope = byId('scope')
  if (report.graphGaps) scope.append(el('p', t(
    'Check skipped files, parser coverage and unlinked references before relying on these paths.',
    'راجع الملفات المستبعدة وحدود المحللات والمراجع غير المرتبطة قبل الاعتماد على المسارات.')))
  if (report.depthLimited) scope.append(el('p', t('Depth limit reached. More readers exist.',
    'وصل البحث لحد العمق وفيه ملفات تانية مرتبطة.')))
  if (report.offset || report.next) scope.append(el('p', t('Search and filters cover this export only.',
    'البحث والتصفية بيشملوا الجزء المصدّر هنا فقط.')))
  byId('coverage').textContent = JSON.stringify({
    depth: report.depth, skipped: report.skipped, reached: report.reached, counts: report.counts
  }, null, 2)
  if (report.next) {
    byId('more').hidden = false
    byId('cursor').textContent = '--depth ' + report.depth + ' --cursor ' + report.next
  }

  const size = 8
  let page = 0
  function show() {
    const term = byId('query').value.toLowerCase().trim()
    const kind = byId('kind').value
    const rows = report.paths.filter(path => {
      if (kind === 'test' && path.kind !== 'test') return false
      if (kind === 'direct' && path.depth !== 1) return false
      if (kind === 'indirect' && path.depth === 1) return false
      return path.hops.some(h => [h.file, h.to, h.name, h.member, h.scope].some(v => v?.toLowerCase().includes(term)))
    })
    const results = byId('results')
    results.replaceChildren()
    const start = page * size
    byId('shown').textContent = rows.length ? [start + 1, '–', Math.min(start + size, rows.length), ' / ', rows.length].join('') : '0'
    byId('back').disabled = !page
    byId('forward').disabled = start + size >= rows.length
    if (!rows.length) results.append(el('p', t('No matching readers in this export.', 'مفيش ملفات مطابقة في الجزء ده.')))
    for (const path of rows.slice(start, start + size)) {
      const item = el('li', '')
      const label = path.kind === 'test' ? t('Test', 'اختبار') : t('Reader', 'قارئ')
      const title = el('div', '', 'top')
      title.append(code(path.file), el('small', label + ' · ' + path.depth))
      item.append(title)
      const chain = el('div', '', 'chain')
      for (const hop of path.hops) {
        const row = el('details', '')
        const evidence = el('summary', '')
        evidence.append(code(hop.file + ':' + hop.line), el('span', hop.relation, 'tag'))
        row.append(evidence)
        const facts = el('dl', '')
        for (const [field, value] of [
          [t('Reference', 'المرجع'), hop.name], [t('Scope', 'النطاق'), hop.scope],
          [t('Member', 'العنصر'), hop.member], [t('Parser', 'المحلل'), hop.parser],
          [t('Target', 'الهدف'), hop.to + (hop.definition ? ':' + hop.definition : '')],
          [t('Sites on this link', 'مواضع نفس العلاقة'), hop.sites],
          ['SHA-256', hop.hash]
        ]) {
          if (value === undefined) continue
          const val = el('dd', '')
          val.append(code(String(value)))
          facts.append(el('dt', field), val)
        }
        row.append(facts)
        chain.append(row)
      }
      chain.append(el('code', report.target, 'destination'))
      item.append(chain)
      results.append(item)
    }
  }
  byId('query').oninput = byId('kind').onchange = () => { page = 0; show() }
  byId('back').onclick = () => { page--; show() }
  byId('forward').onclick = () => { page++; show() }
  show()
}

const css = `
*{box-sizing:border-box}body{margin:0;background:#f3f5f2;color:#152f2c;font:16px/1.6 system-ui,Tahoma,sans-serif}
main{max-width:990px;margin:auto;padding:24px}header,li,aside{background:white;border:1px solid #d6e1de;border-radius:16px;padding:20px}
header{background:#113932;color:#effaf4;border:0}header summary,#range{color:#cbff94}
h1{font-size:clamp(1.4rem,4vw,2.2rem);line-height:1.35;margin:14px 0}
code,pre,#shown,#range{direction:ltr;unicode-bidi:isolate;font:normal .96em/1.55 Consolas,monospace;overflow-wrap:anywhere}
pre{white-space:pre-wrap}header code,.top code,#shown,#range{font-weight:bold}
header p{margin:8px 0}header dl{margin-bottom:0}
.top,nav,.filters{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px}
aside{margin:14px 0}aside p{margin:4px 0}summary{cursor:pointer;font-weight:600;color:#155648;padding:7px 0}
summary:hover{text-decoration:underline}dt{font-size:.86em}dd{margin:0}
dl{display:grid;grid-template-columns:minmax(80px,23%) minmax(0,1fr);gap:8px 18px}
.filters label{display:flex;flex-direction:column;font-weight:600;min-width:0}
.filters label:first-child{flex:1 1 300px}input,select,button{background:#fff;color:#16493f;border:1px solid #729289;border-radius:9px;font:inherit;padding:8px 14px}
button{cursor:pointer}button:disabled{opacity:.5;cursor:default}:focus-visible{outline:3px solid #0d86cd;outline-offset:3px}
nav{margin:16px 0}ol{list-style:none;padding:0}li{margin-block:12px}
small,.tag{font-size:.85rem;border-radius:9px;background:#e6f3ee;color:#22574d;padding:3px 8px}
.tag{margin-inline-start:10px;font-weight:500}.chain{margin:14px 6px 3px;padding-inline-start:20px;border-inline-start:2px solid #8cb6a9}
.chain details,.destination{position:relative}.chain summary{font-size:.95rem}
.chain details:before,.destination:before{content:'';display:block;position:absolute;width:10px;height:10px;border-radius:50%;background:#317968;inset-inline-start:-26px;top:15px}
.destination{display:block;background:#d8efc5;border-radius:8px;color:#174427;padding:6px 8px;font-weight:bold}
[dir=rtl] .destination:before{left:auto;right:-26px}#cursor{display:block;user-select:all;margin:10px 0}
@media(max-width:550px){main{padding:10px}li,header,aside{padding:13px}.filters label{width:100%}.chain{padding-inline-start:15px}.chain details:before,.destination:before{inset-inline-start:-21px}[dir=rtl] .destination:before{right:-21px}dl{grid-template-columns:1fr;gap:4px}dt{font-weight:bold}dd{margin-bottom:8px}}
`

function render(report, lang) {
  const ar = lang === 'ar', t = (en, arabic) => ar ? arabic : en
  const data = JSON.stringify(report).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026')
  const js = '(' + viewer.toString().replace(/\r\n?/g, '\n') + ')(' + data + ', "' + lang + '")'
  const csp = text => "'sha256-" + createHash('sha256').update(text).digest('base64') + "'"
  return `<!doctype html>
<html lang="${lang}" dir="${ar ? 'rtl' : 'ltr'}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${csp(css)}; script-src ${csp(js)}; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>ProofClimb Lens</title><style>${css}</style></head>
<body><main><header><div class="top"><b>ProofClimb · Lens</b><bdi id="range"></bdi></div>
<h1><code id="file"></code></h1>
<p>${t('One shortest path per reader. Expand each step to inspect the reference. Confirm actual behavior separately.', 'أقصر مسار واحد لكل قارئ. افتح كل خطوة لمراجعة المرجع. السلوك الفعلي محتاج اختبار منفصل.')}</p>
<details><summary>${t('Target evidence', 'دليل الملف المستهدف')}</summary><dl>
<dt>${t('Revision', 'بصمة الفهرسة')}</dt><dd><code id="revision"></code></dd>
<dt>SHA-256</dt><dd><code id="hash"></code></dd>
<dt>${t('Parser', 'المحلل')}</dt><dd><code id="parser"></code></dd></dl></details></header>
<aside><div id="scope"></div><details><summary>${t('Coverage and gaps', 'نطاق التحليل والنواقص')}</summary><pre id="coverage"></pre></details>
<div id="more" hidden>${t('Append these options to a fresh Lens command for the next export.', 'أضف الاختيارات دي لأمر Lens جديد لعرض الجزء التالي.')}<code id="cursor"></code></div></aside>
<div class="filters"><label>${t('File or symbol','ابحث بالملف أو الرمز')}<input id="query" type="search"></label>
<label>${t('Show','عرض')}<select id="kind">
<option value="all">${t('All readers','كل الملفات')}</option>
<option value="direct">${t('Direct','مباشر')}</option><option value="indirect">${t('Indirect','غير مباشر')}</option>
<option value="test">${t('Tests','الاختبارات')}</option></select></label></div>
<nav aria-label="${t('Pages in this export','الصفحات في الجزء الحالي')}">
<button id="back">${t('Previous','السابق')}</button><bdi aria-live="polite" id="shown"></bdi><button id="forward">${t('Next','التالي')}</button></nav>
<ol id="results"></ol><noscript>${t('Enable local JavaScript to inspect paths.', 'عرض المسارات يحتاج تشغيل جافاسكريبت محليًا.')}</noscript>
</main><script>${js}</script></body></html>`
}
