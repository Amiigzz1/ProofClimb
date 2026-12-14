// Enrich a draft without resolving decisions, attaching evidence or changing its write set.
import { ordered } from './plan.mjs'

function guidance(task, stage, text) {
  if (stage === 'discover') {
    const actions = new Map([
      ['owner', text('Trace one input to the first rule that changes its result. Compare a competing explanation.',
        'تتبّع مدخلًا حتى أول قاعدة تغيّر نتيجته واختبر تفسيرًا بديلًا.')],
      ['baseline', text('Reproduce the initial result and a control on the same revision and fixture.',
        'أعد إنتاج النتيجة الأصلية وحالة ضابطة بنفس البيانات ونسخة الكود.')],
      ['callers', text('Follow each entry point through its decision and record the reason for any exclusion.',
        'تتبّع كل نقطة دخول حتى القرار وسجّل سبب استبعاد أي مسار.')],
      ['relationships', text('Compare readers and writers of shared records before and after a transition.',
        'قارن مسارات قراءة السجلات المشتركة وكتابتها قبل تغيّر الحالة وبعده.')]
    ])
    return {
      action: actions.get(task.id) ?? text('Trace a concrete example and record where the observation came from.',
        'تتبّع مثالًا محددًا وسجّل مصدر الملاحظة.'),
      check: text('Attach the revision, input and result. Distinguish source predictions from observed behavior.',
        'أرفق نسخة الكود والمدخل والنتيجة وميّز بين توقّعات قراءة الكود والسلوك المرصود.'),
      rollback: text('Withdraw unsupported findings and recheck tasks that relied on them.',
        'اسحب الاستنتاجات غير المثبتة وأعد فحص المهام التي اعتمدت عليها.'),
      risks: [text('A different entry point could produce another result.', 'قد تختلف النتيجة من نقطة دخول أخرى.')]
    }
  }
  if (stage === 'implement') {
    const scope = task.writes?.join(text(', ', '، '))
    return {
      action: scope
        ? text('Preserve the originals and make the agreed change only in ' + scope,
          'احتفظ بالنسخ الأصلية ونفّذ التغيير المتفق عليه فقط في ' + scope)
        : text('Define the exact write set before making the approved change.',
          'حدّد الملفات بدقة قبل تنفيذ التغيير الموافق عليه.'),
      check: text('Compare the diff with the approved files. Replay the original case and its control.',
        'طابق التعديلات مع الملفات المعتمدة وأعد تشغيل الحالة الأصلية والحالة الضابطة.'),
      rollback: text('Restore only this change from the saved originals and verify the previous behavior.',
        'تراجع عن هذا التغيير وحده من النسخ المحفوظة وتأكد من عودة السلوك السابق.'),
      risks: [text('A shared consumer could change behavior.', 'قد يتغيّر سلوك مسار آخر يعتمد على نفس البيانات.')]
    }
  }
  if (stage === 'handoff') return {
    action: text('Review all branches on the final revision. Summarize results, limitations and recovery.',
      'راجع كل المسارات على النسخة النهائية ولخّص النتائج والقيود وخطوات التراجع.'),
    check: text('Match the objective and each acceptance criterion to current evidence and check the final scope.',
      'طابق الهدف وكل شرط قبول مع دليل سارٍ وراجع النطاق النهائي.'),
    rollback: text('Withhold the conclusion and reopen the affected checks if the revision or evidence changed.',
      'أجّل الاستنتاج وأعد فتح الفحوص المتأثرة إذا تغيّرت النسخة أو الدليل.'),
    risks: [text('Earlier evidence may describe a different revision.', 'قد يخص الدليل السابق نسخة مختلفة.')]
  }
  return {
    action: text('Repeat the check independently on the same inputs and record the revision.',
      'أعد الفحص بشكل مستقل بنفس المدخلات وسجّل نسخة الكود.'),
    check: text('Compare actual and expected outcomes at the promised boundary and attach the readback.',
      'قارن النتيجة الفعلية بالمتوقعة عند نقطة القياس المتفق عليها وأرفق ما قرأته.'),
    rollback: text('Keep the failed result and restore the isolated fixture before retrying.',
      'احتفظ بنتيجة الفشل وأعد بيانات التجربة المعزولة لحالتها الأولى قبل المحاولة مجددًا.'),
    risks: [text('A passing check may miss a delayed effect.', 'قد يفوت الفحص الناجح أثرًا متأخرًا.')]
  }
}

// Prefer a ready task with a longer chain left to unblock. Dependencies still decide readiness.
function priorities(order) {
  const depth = new Map(order.map(task => [task.id, 1]))
  let longest = 1
  for (const task of order.toReversed()) {
    for (const id of task.after ?? []) {
      const distance = Math.max(depth.get(id), depth.get(task.id) + 1)
      depth.set(id, distance)
      longest = Math.max(longest, distance)
    }
  }
  return new Map(order.map(task => [task.id, longest - depth.get(task.id) + 1]))
}

export function buildRoadmap(draft, { objective = draft?.objective, language = 'en' } = {}) {
  if (typeof objective !== 'string' || !objective.trim()) throw new Error('Provide a project objective')
  if (!['en', 'ar'].includes(language)) throw new Error('Use language en or ar')
  const text = (en, ar) => language === 'ar' ? ar : en
  // Resolve built-in phase references after filling defaults. Check the graph first
  // so a missing dependency named "handoff" cannot resolve to a generated task.
  const result = structuredClone(draft)
  const order = ordered({ ...result, phases: undefined })
  const { tasks, phases = [] } = result
  if (!Array.isArray(phases)) throw new Error('List named phases')
  const dependencies = new Set(tasks.flatMap(t => t.after ?? []))
  const leaves = tasks.filter(t => !dependencies.has(t.id))
  let final = leaves[0]
  if (leaves.length !== 1 || final.kind !== 'verify' || (final.id !== 'handoff' && final.phase !== 'handoff')) {
    const ids = new Set(tasks.map(t => t.id))
    let id = 'handoff'
    for (let n = 2; ids.has(id); n++) id = 'handoff-' + n
    final = { id, kind: 'verify', after: leaves.map(t => t.id),
      accept: text('Every branch has current evidence and the final result, open limits and recovery steps are documented.',
        'لكل مسار دليل سارٍ، والنتيجة النهائية والقيود وخطوات التراجع موثّقة.') }
    tasks.push(final)
    order.push(final)
  }
  const priority = priorities(order)
  const titles = new Map([
    ['discover', text('Establish current behavior', 'إثبات السلوك الحالي')],
    ['implement', text('Apply the approved change', 'تنفيذ التغيير المعتمد')],
    ['verify', text('Check outcomes and controls', 'فحص النتائج والحالات الضابطة')],
    ['handoff', text('Review final evidence', 'مراجعة الأدلة النهائية')]
  ])
  for (const t of tasks) {
    const stage = t === final ? 'handoff' : t.kind
    t.phase ??= stage
    t.priority ??= priority.get(t.id)
    const defaults = guidance(t, stage, text)
    for (const [key, value] of Object.entries(defaults)) t[key] ??= value
  }
  const used = new Set(tasks.map(t => t.phase))
  for (const [id, title] of titles) {
    if (used.has(id) && !phases.some(p => p?.id === id)) phases.push({ id, title })
  }
  result.objective = objective.trim()
  result.phases = phases
  ordered(result)
  return result
}
