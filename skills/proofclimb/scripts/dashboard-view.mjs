// Serialized as a single CSP-hashed script. Keep this function self-contained.
export function dashboardView() {
  const app = document.querySelector('#app')
  const data = JSON.parse(document.querySelector('#snapshot').textContent)
  const { graph, report, board, team, adapt, runtime, history, memory, lab, benchmark } = data
  const nodes = graph?.nodes || [], edges = graph?.edges || [], rules = graph?.rules || []
  const mission = !!board?.status
  const tasks = board?.tasks || (mission ? [] : report?.tasks), claims = report?.claims
  const index = new Map(nodes.map(n => [n.id, n]))
  let ar = document.documentElement.lang === 'ar'
  const coverage = data.relationships
  let active = mission ? 'work' : graph ? 'map' : board || team || adapt ? 'work' : report || lab || benchmark || runtime || data.rules || coverage ? 'evidence' : history || memory ? 'history' : 'risks'
  let focus = index.get('file:' + graph?.focus) ?? nodes[0]
  let search = '', kind = '', resize, taskFilter = '', phaseFilter = ''
  const tr = (en, arabic) => ar ? arabic : en
  const names = {
    done:'مكتملة', ready:'جاهزة', blocked:'متوقفة', assigned:'مسندة', waiting:'قيد الانتظار', reviewed:'تمت المراجعة',
    awaiting_approval:'بانتظار الموافقة', running:'قيد التنفيذ', active:'قيد التنفيذ', paused:'متوقفة مؤقتًا', review:'تحتاج مراجعة',
    stale:'تحتاج إعادة التحقق', handoff:'التسليم',
    architect:'المعمارية',data:'البيانات',logic:'منطق التطبيق',lifecycle:'دورة الحياة',dependency:'الاعتماديات',qa:'ضمان الجودة',
    reviewer:'المراجع',planner:'التخطيط',implementer:'التنفيذ',verifier:'التحقق المستقل',high:'عالية',medium:'متوسطة',low:'منخفضة',
    discover:'بحث', implement:'تنفيذ', verify:'تحقق', complete:'مكتمل', pending:'معلّق', covered:'تم التحقق', pass:'ناجح', fail:'فشل',
    baseline:'البداية', keep:'قبول', reject:'رفض', goal:'هدف', guard:'سلوك محفوظ', killed:'تم اكتشافه', survived:'لم يُكتشف', invalid:'غير صالح',
    file:'ملف', rule:'قاعدة', table:'جدول', symbol:'رمز', workspace:'مشروع', field:'حقل', effect:'أثر', candidate:'مرشّح',
    source:'الكود', execution:'التنفيذ', artifact:'الملف الناتج', state:'البيانات', config:'الإعدادات', ui:'الواجهة',
    test:'اختبار', uses:'استخدام', imports:'استيراد', contains:'يحتوي', reads:'قراءة', writes:'كتابة',
    attempt:'محاولة', failed:'فشل', observed:'ملاحظ', conditional:'مشروط', confirmed:'مؤكد', exception:'استثناء',
    conflict:'تعارض', historical:'تاريخي', hypothesis:'فرضية', resolved:'محسوم', matches:'مطابق', unverified:'غير متحقق', different:'مختلف', unspecified:'غير محدد',
    modified:'تعديل', added:'إضافة', removed:'حذف', query:'استعلام', read:'قراءة', write:'كتابة', notify:'إشعار', queue:'طابور', cache:'ذاكرة مؤقتة', event:'حدث',
    discoveryRecall:'استرجاع العلاقات', rootCauseAccuracy:'دقة تحديد موقع القرار', falsePositives:'إنذارات خاطئة', cpuMs:'زمن المعالج بالمللي ثانية',
    regressionsCaught:'تراجعات مكتشفة', mutationScore:'نسبة اكتشاف التحويرات', recoverySuccess:'نجاح الاستعادة', elapsedMs:'المدة بالمللي ثانية'
  }
  const name = s => ar && Object.hasOwn(names, s) ? names[s] : String(s ?? '—').replaceAll('_', ' ')
  const h = (tag, cls, ...children) => {
    const el = document.createElement(tag)
    if (cls) el.className = cls
    el.append(...children.filter(x => x !== undefined && x !== null && x !== false))
    return el
  }
  const id = (el, value) => { el.id = value; return el }
  const bdi = text => h('bdi', '', String(text ?? '—'))
  const code = text => h('code', '', bdi(text))
  const line = (cls, ...content) => h('div', cls, ...content)
  const note = text => h('p', 'note', text)
  const title = text => h('h2', '', text)
  const join = values => Array.isArray(values) && values.length ? values.join(' · ') : undefined
  const pair = (n, total) => total == null ? '—' : n + ' / ' + total
  const button = (cls, click, ...content) => {
    const btn = h('button', cls, ...content)
    btn.type = 'button'
    btn.onclick = click
    return btn
  }
  const svg = (tag, attrs) => {
    const item = document.createElementNS('http://www.w3.org/2000/svg', tag)
    for (const [key, val] of Object.entries(attrs)) item.setAttribute(key, val)
    return item
  }
  const glyph = {
    logo: 'M0 12.7 3 9.7 8.6 15.3 20.5 3.4 23.5 6.4 8.6 21.3Z M1.5 19.3 4.5 16.3 7 18.8 4 21.8Z M12.8 21.3 19.5 14.6 23.5 21.3Z',
    map:'M4 4h6v6H4zM14 14h6v6h-6zM10 7h7v7M7 10v7h7',
    work:'M3 6h4v4H3zM3 15h4v4H3zM11 8h10M11 17h10',
    evidence:'M6 3h12v18H6zM9 11l2 2 4-5M9 17h6',
    risks:'M12 3 2 20h20L12 3zM12 9v5m0 3v.3',
    history:'M3 5v5h5M4 9a9 9 0 1 1 .3 7M12 7v5l4 2',
    language:'M3 5h10M8 2v3m3 0Q9 15 3 16M5 9q3 5 6 6m1 6 5-13 5 13M14 17h6',
    search:'M17 10a7 7 0 1 0-14 0 7 7 0 1 0 14 0M15 15l6 6',
    file:'M5 3h10l4 4v14H5zM14 3v5h5M9 12h6M9 16h4',
    rule:'M12 3 3 12l9 9 9-9zM9 12l2 2 4-4',
    field:'M4 5h16v14H4zM4 10h16M10 10v9',
    symbol:'M7 6l-5 6 5 6m10-12 5 6-5 6M14 3l-4 18',
    effect:'M13 2 4 14h7l-1 8 10-13h-8z',
    table:'M4 5h16v14H4zM4 10h16M4 14h16M10 5v14',
    workspace:'M3 5h7l2 3h9v12H3z'
  }
  function icon(kind) {
    const root = svg('svg', { 'aria-hidden':'true', class:'icon', viewBox:'0 0 24 24' })
    root.append(svg('path', { d: Object.hasOwn(glyph, kind) ? glyph[kind] : glyph.map }))
    return root
  }
  function badge(state) {
    const good = ['pass', 'done', 'reviewed', 'keep', 'complete', 'covered', 'killed']
    const bad = ['pending', 'reject', 'blocked', 'fail', 'survived', 'invalid', 'conflict', 'failed', 'different', 'unverified',
      'stale', 'review', 'paused', 'awaiting_approval']
    return h('span', 'badge ' + (good.includes(state) ? 'ok' : bad.includes(state) ? 'warn' : ''), name(state))
  }
  const labeled = (label, text) => text != null && text !== '' ? line('labeled', h('span', '', label), bdi(text)) : null
  const row = (label, extra, status) => line('row', line('grow', bdi(label), extra && note(bdi(extra))), status)
  const box = (label, ...items) => h('section', 'box', title(label), ...items)
  const empty = key => line('empty', icon('file'), tr('Snapshot unavailable', 'الملف غير متاح'), code(key + '.json'))
  function list(items, render) {
    if (!items?.length) return note(tr('No entries recorded.', 'لا توجد عناصر مسجّلة.'))
    const container = line('list')
    let pos = 0
    const more = button('more', () => {
      more.remove()
      const section = items.slice(pos, pos + 60)
      pos += section.length
      container.append(...section.map(render))
      if (pos < items.length) container.append(more)
    }, tr('Show more', 'عرض المزيد'))
    more.onclick()
    return container
  }
  const sourceName = r => r.label ?? r.source ?? r.id ?? r.field ?? r.location ?? r.claim ?? r.kind ?? '—'
  const detail = r => join([r.target, r.task, r.message, r.reason, r.summary, r.file, join(r.path), join(r.reasons),
    join(r.reviewers), join(r.values), join(r.sources), r.kind && r.status && name(r.kind)].filter(Boolean))
  const eventRow = r => row(sourceName(r), detail(r), (r.status || r.kind || r.state) && badge(r.status || r.kind || r.state))
  const alertGroups = () => [
    [tr('Verification', 'التحقق'), report?.reasons],
    [tr('Tracked files changed', 'تغيّرت ملفات ضمن النطاق'), board?.changed],
    [tr('Missing observations', 'فحوص علاقات ناقصة'), coverage?.gaps?.map(g => join([g.transition,g.phase,g.actor,g.surface,g.reason]))],
    [tr('Unreviewed relationships', 'علاقات تحتاج مراجعة'), coverage?.outstanding],
    [tr('Unresolved decisions', 'قرارات مفتوحة'), coverage?.questions],
    [tr('Blocked tasks', 'مهام متوقفة'), tasks?.filter(t => t.state === 'blocked')],
    [tr('Tasks to recheck', 'مهام تحتاج إعادة التحقق'), tasks?.filter(t => t.state === 'stale')],
    [tr('Conflicting reviews', 'مراجعات متعارضة'), team?.conflicts],
    [tr('Open questions', 'أسئلة مفتوحة'), team?.open],
    [tr('Unsubmitted reviews', 'مراجعات لم تُسلّم'), team?.required === false ? [] : team?.missing],
    [tr('Changes to investigate', 'تغييرات تستدعي التحقيق'), adapt?.leads],
    [tr('Policy differences','اختلافات القواعد'), data.rules?.rules?.filter(r => ['unverified', 'different'].includes(r.comparison))],
    [tr('Unlocated policies','سياسات بلا مصدر محدد'), data.rules?.unlocated],
    [tr('Incomplete snapshots', 'لقطات غير مكتملة'), Object.entries(data).filter(([,s]) => s.reason).map(([k,s]) => k + ' · ' + s.reason)],
    [tr('Unexpected effects', 'آثار غير متوقعة'), runtime?.unexpected],
    [tr('Execution notes', 'ملاحظات التشغيل'), runtime?.warnings],
    [tr('Stale findings', 'نتائج تحتاج تحديثًا'), memory?.stale],
    [tr('Test failures', 'إخفاقات الاختبار'), lab?.failures],
    [tr('Undetected or invalid mutations', 'تحويرات غير مكتشفة أو غير صالحة'), lab?.mutations?.results?.filter(r => r.status !== 'killed')],
    [tr('Discovery notes', 'ملاحظات الاكتشاف'), graph?.warnings],
    [tr('Revision mismatch', 'النسخة غير متطابقة'), graph?.revision && runtime?.revision && graph.revision !== runtime.revision
      ? [tr('The graph and runtime trace describe different revisions.', 'الخريطة وسجل التشغيل يخصان نسختين مختلفتين.')] : []],
    [tr('Review mismatch', 'اختلاف نسخة المراجعة'), [team, data.rules].some(s => graph?.revision && s?.revision && graph.revision !== s.revision)
      ? [tr('Recheck rule and team snapshots against this graph.', 'راجع تطابق نسخة القواعد والفريق مع خريطة المشروع.')] : []]
  ].filter(([, rows]) => Array.isArray(rows) && rows.length)
  const alerts = () => alertGroups().reduce((n, [, rows]) => n + rows.length, 0)
  const tone = n => ['table','field'].includes(n.kind) ? 'blue' : ['symbol','rule'].includes(n.kind) ? 'violet' : 'green'
  const nodeLabel = n => String(n.label || n.id)
  const nodeIcon = n => h('span', 'type-icon ' + tone(n), icon(n.kind))
  const nodeTitle = n => line('node-title', bdi(nodeLabel(n)), h('small', '', name(n.kind)))
  function options(values, prompt, selected, onChange, label = name) {
    const el = h('select')
    el.setAttribute('aria-label', prompt)
    for (const value of ['', ...values]) {
      const op = h('option', '', value ? label(value) : prompt)
      op.value = value
      el.append(op)
    }
    el.value = selected
    el.onchange = () => onChange(el.value)
    return el
  }
  function graphPage() {
    if (!graph) return empty('graph')
    const target = id(line('diagram'), 'network')
    const nodeList = id(line('node-list'), 'node-list')
    const total = h('small')
    const input = id(h('input'), 'search')
    input.type = 'search'
    input.value = search
    input.placeholder = tr('Search nodes', 'بحث في العناصر')
    input.setAttribute('aria-label', input.placeholder)
    input.oninput = () => { search = input.value; searchNodes() }
    const select = id(options(new Set(nodes.map(n => n.kind).filter(Boolean)), tr('All types', 'كل الأنواع'), kind,
      value => { kind = value; searchNodes() }), 'kind')
    const sidebar = line('box side', line('split', title(tr('Explorer', 'عناصر المشروع')), total),
      line('search', icon('search'), input), select, nodeList)
    const rulesBox = line('box')
    function choose(n) {
      focus = n
      for (const btn of nodeList.querySelectorAll('button[data-node]')) btn.setAttribute('aria-pressed', btn.dataset.node === n.id)
      draw()
    }
    function searchNodes() {
      const query = search.trim().toLowerCase()
      const subset = nodes.filter(n => (!kind || n.kind === kind) && (nodeLabel(n) + ' ' + n.id).toLowerCase().includes(query))
      total.textContent = pair(subset.length, nodes.length)
      nodeList.replaceChildren(subset.length ? list(subset, n => {
        const btn = button('node', () => choose(n), nodeIcon(n), nodeTitle(n))
        btn.dataset.node = n.id
        btn.setAttribute('aria-pressed', focus?.id === n.id)
        btn.title = nodeLabel(n)
        return btn
      }) : note(tr('No matching nodes.', 'لا توجد عناصر مطابقة.')))
    }
    function draw() {
      resize?.disconnect()
      if (!focus) {
        target.replaceChildren(note(tr('No nodes recorded.', 'لا توجد عناصر مسجّلة.')))
        rulesBox.replaceChildren(title(tr('Rules','القواعد')), list(rules, eventRow))
        return
      }
      const key = focus.id
      const neighbors = edges.filter(e => e.from === key || e.to === key)
      const columns = [new Map(), new Map()]
      for (const e of neighbors) {
        const outgoing = e.from === key
        const other = outgoing ? e.to : e.from
        if (other !== key && index.has(other)) columns[Number(outgoing)].set(other, index.get(other))
      }
      const paths = svg('svg', { 'aria-hidden':'true', class:'arcs' })
      const central = line('hub', nodeIcon(focus), bdi(nodeLabel(focus)), h('small', '', name(focus.kind)))
      central.title = focus.id
      const column = (items, label) => {
        const cards = [...items.values()].slice(0, 4).map(n => {
          const btn = button('neighbor', () => { input.value = search = select.value = kind = ''; searchNodes(); choose(n) }, nodeIcon(n), bdi(nodeLabel(n)))
          btn.title = nodeLabel(n)
          return btn
        })
        return line('branch', h('small', '', label + ' · ' + items.size), ...cards)
      }
      const diagram = line('canvas', paths, column(columns[0], tr('Incoming', 'وارد')), central,
        column(columns[1], tr('Outgoing', 'صادر')))
      function arcs() {
        paths.replaceChildren()
        if (!diagram.isConnected || diagram.clientWidth < 540) return
        const box = diagram.getBoundingClientRect(), mid = central.getBoundingClientRect()
        for (const card of diagram.querySelectorAll('button')) {
          const r = card.getBoundingClientRect()
          const left = r.left < mid.left
          const x = (left ? r.right : r.left) - box.left
          const end = (left ? mid.left : mid.right) - box.left
          const a = r.top + r.height / 2 - box.top, b = mid.top + mid.height / 2 - box.top
          const cx = (x + end) / 2
          paths.append(svg('path', { d: 'M' + x + ' ' + a + ' C' + cx + ' ' + a + ' ' + cx + ' ' + b + ' ' + end + ' ' + b }))
          paths.append(svg('circle', { cx:x, cy:a, r:3 }))
        }
      }
      const edgesView = list(neighbors, e => {
        const other = e.from === key ? e.to : e.from
        const node = index.get(other)
        const value = node ? button('edge', () => choose(node), bdi(nodeLabel(node))) : code(other)
        return line('row', value, badge(e.kind), h('small', '', e.from === key ? tr('Outgoing', 'صادر') : tr('Incoming', 'وارد'),
          e.line != null ? ' · ' + e.line : ''))
      })
      const caption = line('split', title(tr('Direct connections','الروابط المباشرة')), code(key))
      const panel = h('details', 'edges', h('summary', '', tr('All direct links','كل الروابط المباشرة') + ' · ' + neighbors.length), edgesView)
      target.replaceChildren(caption, diagram, panel)
      if (columns.some(c => c.size > 4)) target.append(note(tr('Up to four neighbors per direction are drawn. Expand the list for every link.',
        'يظهر حتى أربعة عناصر في كل اتجاه. افتح القائمة لرؤية جميع الروابط.')))
      const related = rules.filter(r => key === r.id || key === 'rule:' + r.id || String(r.location).startsWith(nodeLabel(focus) + ':') ||
        r.fields?.includes(nodeLabel(focus)) || columns.some(c => c.has(r.id) || c.has('rule:' + r.id)))
      const ruleRow = r => row(r.location ?? r.id, join([name(r.kind), ...(r.fields || [])]), badge(r.status || 'candidate'))
      rulesBox.replaceChildren(title(tr('Candidate rules', 'القواعد المحتملة') + ' · ' + rules.length),
        note(tr('Confirm each condition in the source and in a test.', 'راجع كل شرط في الكود وتحقّق منه باختبار.')),
        ...(related.length ? [list(related, ruleRow)] : []),
        ...(related.length < rules.length ? [h('details', '', h('summary', '', tr('All rules','كل القواعد')), list(rules, ruleRow))] : []))
      resize = new ResizeObserver(arcs)
      resize.observe(diagram)
      requestAnimationFrame(arcs)
    }
    searchNodes()
    draw()
    return line('layout', sidebar, line('stack', line('box', target), rulesBox))
  }

  function workPage() {
    const items = line('list')
    const phases = new Set((tasks || []).map(t => t.phase).filter(Boolean))
    const titles = new Map(board?.phases?.map(p => [p.id, p.title]))
    const phaseName = p => titles.get(p) || name(p)
    function show() {
      const visible = (tasks || []).filter(t => (!taskFilter || t.state === taskFilter) && (!phaseFilter || t.phase === phaseFilter))
      items.replaceChildren(list(visible, t =>
        h('details', '', h('summary', '', line('split', code(t.id), badge(t.state)), note(bdi(t.accept ?? t.kind))),
          labeled(tr('Last checkpoint','آخر نقطة حفظ'), t.checkpoint), labeled(tr('Observed result','النتيجة المرصودة'), t.observed),
          labeled(tr('Evidence files','ملفات الدليل'), join(t.evidence)),
          t.historical ? note(tr('Earlier revision. Recheck on the current files.', 'نتيجة لنسخة سابقة. أعد الفحص على الملفات الحالية.')) :
            t.checksRequired && labeled(tr('Checks matched','الفحوص المطابقة'), pair(t.matched, t.checksRequired)),
          labeled(tr('Evidence layers','مستويات الأدلة'), join(t.layers)),
          labeled(tr('Assigned reviewers','المراجعون المكلّفون'), join(t.reviewers)),
          labeled(tr('Phase','المرحلة'), t.phase && phaseName(t.phase)), labeled(tr('Priority','الأولوية'), t.priority),
          labeled(tr('Kind','النوع'), name(t.kind)), labeled(tr('Depends on','يعتمد على'), join(t.after)),
          labeled(tr('Action','الإجراء'), t.action), labeled(tr('Check','طريقة التحقق'), t.check),
          labeled(tr('Writes','ملفات التعديل'), join(t.writes)), labeled(tr('Blockers','عوائق'), join(t.reasons)),
          labeled(tr('Risks','المخاطر'), join(t.risks) || t.risk), labeled(tr('Recovery','الاستعادة'), t.rollback || t.recovery))))
    }
    const filter = id(options(new Set((tasks || []).map(t => t.state).filter(Boolean)), tr('All tasks','كل المهام'), taskFilter,
      value => { taskFilter = value; show() }), 'task-filter')
    const phase = phases.size > 0 && id(options(phases, tr('All phases','كل المراحل'), phaseFilter,
      value => { phaseFilter = value; show() }, phaseName), 'phase-filter')
    show()
    const agents = team && list(team.agents, a => row(name(a.role || a.id), join([a.task, a.brief].filter(Boolean)), badge(a.state)))
    const estimates = adapt && list(adapt.priorities, p => h('details', '', h('summary', '', line('split', code(p.id), badge(p.risk))),
      labeled(tr('Tools','الأدوات'), join(p.tools)), labeled(tr('Checks','الفحوص'), join(p.checks)),
      labeled(tr('Estimated minutes','الوقت المتوقع بالدقائق'), p.estimatedMinutes),
      labeled(tr('Estimated tokens','عدد الرموز المتوقع'), p.estimatedTokens),
      labeled(tr('Cost units','وحدات التكلفة'), p.costUnits), labeled(tr('Recovery','الاستعادة'), p.recovery)))
    const plan = tasks ? box(tr('Work plan','خطة العمل'), phase ? line('inline', phase, filter) : filter, items) : empty('board')
    const reviews = team && box(tr('Agent assignments','توزيع الأدوار'),
        team.required === false && team.missing?.length ? note(tr('Optional briefs awaiting evidence.','تكليفات اختيارية لم تصل أدلتها بعد.')) : null,
        agents)
    const risks = adapt && box(tr('Risk & estimates', 'المخاطر والتقديرات'), labeled(tr('Affected tasks','المهام المتأثرة'), join(adapt.affected)), estimates)
    if (!mission) return line('columns', plan, reviews || empty('team'), risks)
    const current = tasks.find(t => t.id === board.active)
    const progress = box(tr('Execution progress','تقدّم التنفيذ'),
      board.sourceChecked === false && note(tr('Recheck project files before resuming.', 'راجع ملفات المشروع قبل الاستئناف.')),
      labeled(tr('Tracked files changed','تغيّرت ملفات ضمن النطاق'), join(board.changed)),
      labeled(tr('Current task','المهمة الحالية'), board.active ?? '—'),
      labeled(tr('Last checkpoint','آخر نقطة حفظ'), current?.checkpoint),
      labeled(tr('Next task','المهمة التالية'), board.next ?? '—'),
      ...[...phases].map(p => {
        const group = tasks.filter(t => t.phase === p)
        const done = group.filter(t => t.state === 'done').length
        const bar = h('progress')
        bar.setAttribute('aria-label', phaseName(p))
        bar.max = group.length
        bar.value = done
        return line('phase', line('split', bdi(phaseName(p)), code(pair(done, group.length))), bar)
      }))
    return line('columns mission', progress, plan, reviews, risks)
  }
  function evidencePage() {
    const results = []
    const verdict = v => badge(v === true ? 'pass' : v === false ? 'fail' : 'pending')
    if (coverage) results.push(box(tr('Relationship coverage','تغطية العلاقات'),
      labeled(tr('Observed cases','حالات تم التحقق منها'), pair(coverage.covered, coverage.required)),
      coverage.decision && badge(coverage.decision),
      coverage.questions?.length ? list(coverage.questions, q=>row(q)) : null,
      coverage.outstanding?.length ? list(coverage.outstanding, q=>row(q)) : null,
      coverage.gaps?.length ? list(coverage.gaps, g=>row(join([g.transition,g.phase,g.actor,g.surface]),g.reason)) : null))
    if (report) results.push(box(tr('Checks','الفحوص'),
      line('claim header', name('goal'), name('baseline'), tr('Kept','المقبولة')),
      list(claims, c => h('details', '',
        h('summary', '', line('claim', bdi(c.check), verdict(c.before), verdict(c.after))),
        note(join([name(c.role), name(c.layer)])), labeled(name('baseline'), join(c.baselineFiles)),
        labeled(tr('Kept', 'المقبولة'), join(c.keptFiles)))),
      title(tr('Changed files','الملفات المتغيرة')), list(report.changes, c => row(c.file, null, badge(c.change)))))
    if (runtime) results.push(box(tr('Runtime effects','آثار التشغيل'), badge(runtime.decision),
      runtime.observed?.some(e=>e.status==='attempt') ? note(tr('Statement attempts require separate outcome checks.','تحقّق من نتيجة كل عملية على حدة. تسجيل المحاولة لا يثبت نجاحها.')) : null,
      labeled(tr('Matched edges','الروابط المطابقة'), runtime.matched), labeled(tr('Unobserved edges','روابط غير مُلاحظة'), runtime.unobserved), list(runtime.observed, eventRow)))
    if (data.rules) results.push(box(tr('Rule review','مراجعة القواعد'), list(data.rules.rules, r =>
      row(r.location || r.id, join([name(r.status), ...(r.evidence || [])]), badge(r.comparison)))))
    if (lab) {
      const m = lab.mutations
      const score = typeof m?.score === 'number' ? Math.round(m.score * 1000) / 10 + '%' : '—'
      results.push(box(tr('Experiments','التجارب'), badge(lab.decision),
        labeled(tr('Scenarios','السيناريوهات'), lab.scenarios), labeled(tr('Seed','بذرة التوليد'), lab.seed),
        labeled(tr('Counterexample','مثال مضاد'), join(lab.counterexample?.path)),
        m && line('listed', labeled(name('mutationScore'), score), labeled(name('killed'), m.killed),
          labeled(name('survived'), m.survived), labeled(name('invalid'), m.invalid),
          h('details', '', h('summary', '', tr('Mutations','التحويرات')), list(m.results, eventRow))),
        h('details','', h('summary', '', tr('Differences','الفروق') + ' · ' + (lab.differences?.length ?? '—')), list(lab.differences, eventRow))))
    }
    if (benchmark) results.push(box(tr('Benchmark','تقييم الأداء'),
      labeled(tr('Passed cases','الحالات الناجحة'), pair(benchmark.passed, benchmark.total)),
      ...Object.entries(benchmark.metrics || {}).map(([key,v]) => labeled(name(key), v ?? '—'))))
    return results.length ? line('columns', ...results) : empty('report')
  }
  function riskPage() {
    const sections = alertGroups().map(([label, rows]) => box(label, list(rows, r => typeof r === 'string' ? row(r) : eventRow(r))))
    return line('columns', ...(sections.length ? sections : [box(tr('Review queue','قائمة المراجعة'),
      note(tr('No issues listed in these snapshots. Check coverage separately.', 'لا توجد ملاحظات مسجّلة في هذه الملفات. راجع التغطية بشكل مستقل.')))]))
  }
  function historyPage() {
    const rounds = history && list(history.rounds, r =>
      line('round', row(tr('Round ', 'الجولة ') + r.id, r.revision, badge(r.decision)),
        labeled(tr('Reasons','الأسباب'), join(r.reasons)), labeled(tr('Recovery','الاستعادة'), r.recovery)))
    return line('columns', history ? box(tr('Recorded rounds','الجولات المسجّلة'), rounds) : empty('history'),
      memory ? box(tr('Project memory','ذاكرة المشروع'),
        labeled(tr('Fresh','حديثة'), memory.fresh?.length), list(memory.fresh, eventRow),
        labeled(tr('Stale','تحتاج مراجعة'), memory.stale?.length), list(memory.stale, eventRow)) : empty('memory'))
  }
  function render() {
    resize?.disconnect()
    document.documentElement.lang = ar ? 'ar' : 'en'
    document.documentElement.dir = ar ? 'rtl' : 'ltr'
    const heading = tr('Project dashboard', 'لوحة المشروع')
    document.title = 'ProofClimb · ' + heading
    const lang = id(button('lang', () => { ar = !ar; render() }, icon('language'), tr('العربية', 'English')), 'lang')
    const brand = h('strong', 'brand', icon('logo'), 'ProofClimb')
    brand.dir = 'ltr'
    const header = h('header', '', line('split shell', brand, line('inline', note(tr('Local snapshot', 'لقطة محلية')), lang)))
    const tabs = [
      ['map', tr('Relationships','العلاقات'), graphPage], ['work', tr('Work & agents','المهام والفريق'), workPage],
      ['evidence',tr('Evidence','الأدلة'), evidencePage], ['risks', tr('Review','المراجعة'), riskPage],
      ['history', tr('History','السجل'), historyPage]
    ]
    const open = key => { active = key; render() }
    const nav = h('nav', '', ...tabs.map(([key, label]) => {
      const btn = id(button('tab', () => open(key), icon(key), label), 'tab-' + key)
      btn.setAttribute('aria-pressed', active === key)
      return btn
    }))
    const metric = (key, label, count) => button('metric', () => open(key), icon(key), h('span', '', label), h('b', '', count))
    const metrics = line('metrics',
      metric('map', tr('Nodes','العناصر'), graph?.nodes?.length ?? '—'),
      metric('work', tr('Tasks done','مهام مكتملة'), pair(tasks?.filter(t => t.state === 'done').length, tasks?.length)),
      coverage && !claims?.length ? metric('evidence', tr('Observed cases','حالات مرصودة'), pair(coverage.covered,coverage.required)) :
        metric('evidence', tr('Checks passed','فحوص ناجحة'), pair(claims?.filter(c => c.after === true).length, claims?.length)),
      metric('risks', tr('Review items','نقاط للمراجعة'), alerts()))
    const objective = board?.objective || report?.objective || team?.objective || graph?.focus || heading
    const page = tabs.find(([key]) => key === active)[2]
    const revision = mission ? board.revision : report?.keptRevision || graph?.revision
    app.replaceChildren(header, line('shell',
      line('top', line('split', h('h1', '', bdi(objective)), mission ? badge(board.status) : report?.decision ? badge(report.decision) :
        coverage?.decision === 'pending' && badge('pending')),
        (heading !== objective || revision) && line('inline', heading !== objective && note(heading), revision && code(String(revision).slice(0, 12)))), metrics, nav,
      page(), h('footer', '', note(tr('Included snapshots', 'الملفات المعروضة')), code(join(Object.keys(data))),
        note(tr('Read-only. Each status belongs to its recorded scope.', 'للقراءة فقط. كل نتيجة تخص نطاقها المسجّل.')))))
  }
  render()
}
