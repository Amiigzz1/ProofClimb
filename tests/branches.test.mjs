import { test } from 'node:test'
import assert from 'node:assert/strict'
import { branches } from '../skills/proofclimb/scripts/branches.mjs'

const scan = (text, file = 'logic.js') => branches(file, text, ['add', 'take', 'peek'])
const entry = (action, line, reads = [], writes = [], bounds = []) => ({ action, line, reads, writes, bounds })

test('literal TypeScript dictionaries, grouped predicates and branch-local field effects', () => {
  const code = [
    "const weights: Record<string, number> = {add: 7, 'take': 5, absent: 1,} as const",
    'function change(s: State, command: string) {',
    '  if (Object.hasOwn(weights, command)) {',
    '    if (s.basket.length >= 4) return null',
    '    s.basket[s.index].push(s.day + 2)',
    '    s.counter += weights[command]',
    '    s.open = false',
    '  }',
    "  if ('peek' === command) return s.basket",
    "  if (command === 'absent') s.unrelated++",
    '}'
  ].join('\r\n')
  const group = label => entry(label, 3, ['basket', 'counter', 'day', 'index'], ['basket', 'counter', 'open'], [2, 4])
  assert.deepEqual(scan(code, 'engine.ts'), {
    entries: [group('add'), group('take'), entry('peek', 9, ['basket'])], warnings: []
  })
  const grouped = "if ((event.type === 'add') || 'take' == event.type) state.held++\nelse if(event.type == 'peek') return state.held"
  assert.deepEqual(scan(grouped).entries, [entry('add', 1, ['held'], ['held']), entry('take', 1, ['held'], ['held']),
    entry('peek', 2, ['held'])])
})

test('stacked switch cases point to their respective lines and stop at default', () => {
  const code = [
    'switch (event.kind) {',
    "  case 'add':",
    "  case 'take': { s.values.splice(s.offset, 1); break }",
    "  case 'peek': return s.values.length",
    '  default: s.other = 0',
    '}'
  ].join('\n')
  const group = (action, line) => entry(action, line, ['offset', 'values'], ['values'])
  assert.deepEqual(scan(code, 'logic.mjs').entries, [group('add', 2), group('take', 3), entry('peek', 4, ['values'])])
})

test('PHP supports both object and array fields, mutators, nested guards, and line comments', () => {
  const code = [
    '<?php',
    "# if ($op === 'add') $s->fake++;",
    "if ($op === 'add') {",
    "  if (count($s['items']) < 6) array_push($s['items'], $s->owner);",
    "  $s['totals'][$s['owner']] += 1;",
    '} else switch ($op) {',
    "  case 'take': array_pop($s['items']); break;",
    "  case 'peek': return $s->owner;",
    '}',
    '?>'
  ].join('\r')
  assert.deepEqual(scan(code, 'engine.php'), {
    entries: [entry('add', 3, ['items', 'owner', 'totals'], ['items', 'totals'], [6]),
      entry('take', 7, ['items'], ['items']), entry('peek', 8, ['owner'])], warnings: []
  })
})

test('ignores comments, regexes, quoted text, and nested template interpolations without executing code', () => {
  const code = [
    'throw new Error("must never run")',
    '// if (op == "add") { s.decoy++ }',
    '/* switch(op) { case "add": s.decoy++ } */',
    'const string = "if (op === \'add\') { s.decoy++ }"',
    'const template = \x60fake \x24{wrap(\x60nested if(op === "add"){s.decoy++}\x60)}',
    'if(op === "take"){s.decoy++}\x60',
    'const pattern = /if(op === "add"){s.decoy++}/g',
    'if(op === "peek") return s.real'
  ].join('\n')
  assert.deepEqual(scan(code), { entries: [entry('peek', 8, ['real'])], warnings: [] })
})

test('rejects mixed selectors, unresolved dictionaries and unsupported conditions without emitting source', () => {
  const code = [
    "if (left === 'add' || right === 'take') s.bad++",
    "const map = {add:1, ...computed}",
    'if (Object.hasOwn(map, op)) s.bad++',
    "if (op === 'add' && allowed) s.bad++",
    "if (op === 'peek') {",
    '  s.password = "PRIVATE_VALUE"',
    '  s.apiKey = s.secretField',
    '  s.safe = 987654321',
    "  if (s.count >= 3) return 'EXTRA_VALUE'",
    '}'
  ].join('\n')
  const result = scan(code)
  assert.deepEqual(result.entries, [entry('peek', 5, ['count'], ['safe'], [3])])
  assert.ok(result.warnings.some(w => w.includes('ambiguous')))
  assert.ok(result.warnings.some(w => w.includes('dictionary')))
  assert.doesNotMatch(JSON.stringify(result), /password|apiKey|secretField|PRIVATE|EXTRA|987654321|computed|bad/)
  const dynamic = scan("if (['add', 'take'].includes(op)) s.unverified++")
  assert.deepEqual(dynamic.entries, [])
  assert.ok(dynamic.warnings.some(w => w.includes('unsupported')))
})

test('duplicate branches and possible fallthrough remain visible as hypotheses with warnings', () => {
  const result = scan("if (a === 'add') s.enabled = true;\nswitch (a) { case 'add': s.items++; case 'peek': return s.items; }")
  assert.deepEqual(result.entries, [entry('add', 1, [], ['enabled']), entry('add', 2, ['items'], ['items']),
    entry('peek', 2, ['items'])])
  assert.ok(result.warnings.some(w => w.includes('Multiple')))
  assert.ok(result.warnings.some(w => w.includes('fallthrough')))
})

test('malformed or excessive input cannot leak partial evidence or parser details', () => {
  const prefix = "if (op === 'add') s.held++;\n"
  for (const suffix of ['/* unterminated', '"unterminated', '\x60unterminated', '(', '([)]',
    '('.repeat(65) + ')'.repeat(65), ';'.repeat(100001), ' '.repeat(1048576)]) {
    const result = scan(prefix + suffix)
    assert.deepEqual(result.entries, [])
    assert.equal(result.warnings.length, 1)
    assert.doesNotMatch(result.warnings[0], /held|unterminated/)
  }
  assert.deepEqual(scan(prefix, 'other.py').entries, [])
  assert.deepEqual(scan('<?php ' + prefix + '<<<DOC', 'x.php').entries, [])
})

test('bounds emitted branches and field sets with explicit truncation', () => {
  const code = "if (op === 'add') s.held++;\n".repeat(800)
  const result = scan(code)
  assert.equal(result.entries.length, 512)
  assert.ok(result.warnings.some(w => w.includes('truncated')))
  const body = Array.from({ length: 60 }, (_, i) => 's.v' + i + '++').join(';')
  const fields = scan("if (op === 'peek') {" + body + '}')
  assert.equal(fields.entries[0].writes.length, 48)
  assert.ok(fields.warnings.some(w => w.includes('truncated')))
})

test('block-local dictionaries cannot be resolved through shadowing or dynamic expressions', () => {
  const code = [
    'const rates = {add:1}',
    'function first(rates, op) { if (Object.hasOwn(rates, op)) s.wrong++ }',
    'const second = rates => { if (Object.hasOwn(rates, op)) s.wrong++ }',
    'function third() { if (Object.hasOwn(rates, op)) s.wrong++; const rates = load() }',
    'const dynamic = {take:1}.unknown',
    'if (Object.hasOwn(dynamic, op)) s.wrong++',
    'function valid(op) { if (Object.hasOwn(rates, op)) s.count++ }'
  ].join('\n')
  const result = scan(code)
  assert.deepEqual(result.entries, [entry('add', 7, ['count'], ['count'])])
  assert.ok(result.warnings.some(w => w.includes('dictionary')))
})

test('nested disjunctions, unbraced statements and small unsigned comparisons stay local', () => {
  const code = [
    "if (op === 'add' || (op === 'take' || op === 'peek')) s.count++",
    's.unrelated++',
    "if (op === 'other') return s.unrelated"
  ].join('\n')
  assert.deepEqual(scan(code).entries, ['add', 'take', 'peek'].map(action => entry(action, 1, ['count'], ['count'])))
  const offsets = scan("if (op == 'peek') { s[key] = -7; if (5 <= s.count) return s.items.at(-1) }")
  assert.deepEqual(offsets.entries, [entry('peek', 1, ['count', 'items'], [], [5])])
  assert.ok(offsets.warnings.some(w => w.includes('field write')))
})

test('PHP accepts case-insensitive controls but declines mixed-language input', () => {
  const result = scan("<?php SWITCH ($op) { CASE 'add': $s->count++; BREAK; DEFAULT: return; } ?>", 'mixed.php')
  assert.deepEqual(result, { entries: [entry('add', 1, ['count'], ['count'])], warnings: [] })
  const page = scan("<p>if ($op == 'peek') return $s->wrong;</p><?php return 0; ?>", 'page.php')
  assert.deepEqual(page.entries, [])
  assert.ok(page.warnings.length)
})

test('deep overlapping bodies share a finite analysis budget', () => {
  const code = "if (op === 'add') {".repeat(20) + 's.items++;'.repeat(4000) + '}'.repeat(20)
  const result = scan(code)
  assert.deepEqual(result.entries, [])
  assert.ok(result.warnings.some(w => w.includes('budget')))
})

test('decline simple typed or destructured shadowing and direct dictionary edits', () => {
  for (const line of [
    'function fn(ops: Map, op: string): void { if (Object.hasOwn(ops, op)) s.bad++ }',
    'function fn({ops}, op) { if (Object.hasOwn(ops, op)) s.bad++ }',
    'delete ops.add; if (Object.hasOwn(ops, op)) s.bad++',
    'ops.take = 2; if (Object.hasOwn(ops, op)) s.bad++'
  ]) {
    const result = scan('const ops = {add:1}; ' + line, 'rules.ts')
    assert.deepEqual(result.entries, [])
    assert.ok(result.warnings.length)
  }
})

test('compound literal guards retain the fields that gate an operation',()=>{
  const r = scan("if (op === 'add' && s.key !== null && s.full === false) s.queue.push(item)")
  assert.deepEqual(r.entries,[entry('add',1,['full','key','queue'],['queue'])])
  assert.deepEqual(scan("if (op==='add' && isReady(s)) s.queue.push(item)").entries,[])
  assert.deepEqual(scan("if (op==='add' && s.key !== null || ready) s.bad++").entries,[])
})
