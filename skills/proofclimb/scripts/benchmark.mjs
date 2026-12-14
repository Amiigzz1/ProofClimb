#!/usr/bin/env node
// Offline calibration on fixed, disposable projects. The analyzer is never passed the reference answers.
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { graph } from './graph.mjs'
import { candidates } from './rules.mjs'
import { recorder, runtime } from './runtime.mjs'
import { runLab } from './lab.mjs'
import { memory } from './memory.mjs'

const cases = [
  {
    name:'javascript', focus:'assign.mjs', fields:['active','team_id'],
    files:{
      'assign.mjs':'export function assign(item, team) {\n  if (item.active && item.team_id !== team) item.team_id = team\n}',
      'editor.mjs':"import {assign} from './assign.mjs'\nexport const edit = assign",
      'count.sql':'SELECT team_id, COUNT(*) FROM records GROUP BY team_id',
      'unrelated.mjs':'export const team_index = 1'
    },
    expected:['assign.mjs','editor.mjs','count.sql'], location:'assign.mjs:2'
  },
  {
    name:'python', focus:'schema.sql', fields:['branch_id','closed_at'],
    files:{
      'schema.sql':'CREATE TABLE loans (branch_id INTEGER, closed_at TEXT)',
      'service.py':'def eligible(loan, branch):\n    if loan.branch_id == branch and loan.closed_at is None:\n        return True\n    return False',
      'export.py':'def totals(db):\n    return db.execute("SELECT branch_id, COUNT(*) FROM loans GROUP BY branch_id")',
      'other.py':'def count(branch): return 0'
    },
    expected:['schema.sql','service.py','export.py'],location:'service.py:2'
  },
  {
    name:'php',focus:'Item.php',fields:['owner_id','archived_at'],
    files:{
      'Item.php':"<?php\nclass Item { public $owner_id; public $archived_at; }",
      'Rules.php':'<?php\nfunction visible($r,$id) {\n  if ($r->owner_id == $id && !$r->archived_at) return true;\n  return false;\n}',
      'Report.sql':'SELECT owner_id, COUNT(*) FROM items GROUP BY owner_id',
      'notes.php':'<?php $number = 10;'
    },
    expected:['Item.php','Rules.php','Report.sql'],location:'Rules.php:3'
  }
]

function shelf(fault) {
  return () => {
    let owner = 'a', issued = null, events = []
    return action => {
      if (action === 'open') issued = owner
      if (action === 'move') {
        owner = owner === 'a' ? 'b' : 'a'
        if (fault === 'rewrite' && issued) issued = owner
      }
      if (action === 'close') issued = null
      if (action === 'send' && issued) {
        events.push(fault === 'stale' ? issued : owner)
        if (fault === 'duplicate') events.push(owner)
      }
      return { owner, issued, events:[...events] }
    }
  }
}
const expectedSteps = ['open','move','send']
const faults = ['rewrite','stale','duplicate']
const suite = {
  baseline:shelf(),candidate:shelf(),actions:['open','move','send','close','refresh'],
  examples:[['open','refresh','move','refresh','send'],['open','close','send']],
  seed:617, runs:48,steps:10,mutants:Object.fromEntries(faults.map(f=>[f,shelf(f)]))
}

export async function benchmark() {
  const start = performance.now()
  const cpu = process.cpuUsage()
  const scratch = mkdtempSync(join(tmpdir(),'proofclimb-score-'))
  const results = []
  function score(name,pass,details) {
    results.push({name,pass:!!pass,details})
  }
  let truth=0,found=0,extra=0,localized=0,caught=0
  try {
    for (const test of cases) {
      const root = join(scratch,test.name)
      mkdirSync(root)
      for (const [file,body] of Object.entries(test.files)) writeFileSync(join(root,file),body)
      const map = graph(root,test.focus)
      const files = map.nodes.filter(n=>n.kind==='file').map(n=>n.label)
      const missing = test.expected.filter(f=>!files.includes(f))
      const unrelated = files.filter(f=>!test.expected.includes(f))
      found += test.expected.length-missing.length
      truth += test.expected.length
      extra += unrelated.length
      score(test.name+' connections',!missing.length && !unrelated.length,{missing,unrelated})
      const ranked = candidates(map,test.fields)
      const best = ranked.filter(r=>r.score===ranked[0].score).map(r=>r.location)
      const correct = best.length===1 && best[0]===test.location
      localized += Number(correct)
      score(test.name+' decision location',correct,{expected:test.location,actual:best})
    }
    const dir = join(scratch,'javascript')
    const map = graph(dir,'assign.mjs')
    const capture = recorder(map.revision)
    const row = {team_id:1,active:true}
    const mod = await import(pathToFileURL(join(dir,'assign.mjs')).href)
    capture.wrap('assign.mjs','write','item.team_id',mod.assign,()=>row.team_id)(row,2)
    const before = runtime(map,capture.packet())
    const outbox=[]
    capture.wrap('worker.mjs','notify','mailer.send',()=>outbox.push(row.team_id))()
    const after = runtime(map,capture.packet())
    score('delayed effect',before.decision==='covered' && after.decision==='pending' &&
      after.unexpected.length===1 && outbox[0]===2,{unexpected:after.unexpected.length})

    const clean = await runLab(suite)
    score('clean candidate',clean.decision==='pass',{seed:suite.seed,scenarios:clean.scenarios})
    score('seeded mutations',clean.mutations.killed===faults.length && clean.mutations.score===1,
      {killed:clean.mutations.killed,total:faults.length})
    for (const fault of faults) {
      const broken = await runLab({...suite,candidate:shelf(fault)})
      const detected = broken.decision==='fail' && broken.differences.length>0
      caught += Number(detected)
      score('regression '+fault,detected,{path:broken.counterexample?.path})
      if (fault==='stale') {
        const replay = await runLab({...suite,candidate:shelf(fault)},{replay:broken.counterexample?.path})
        score('minimal replay',JSON.stringify(broken.counterexample?.path)===JSON.stringify(expectedSteps) &&
          replay.decision==='fail' && replay.scope==='replay',{path:broken.counterexample?.path})
      }
    }
    const store=join(scratch,'knowledge')
    mkdirSync(join(store,'evidence'),{recursive:true})
    writeFileSync(join(store,'evidence/result.json'),JSON.stringify({team:row.team_id}))
    writeFileSync(join(store,'notes.json'),JSON.stringify({notes:[{id:'ownership',kind:'relationship',
      summary:'Observe the assignment',sources:['assign.mjs'],evidence:['evidence/result.json']}]}))
    memory('save',dir,store,'calibration')
    const path = join(dir,'assign.mjs')
    const saved = readFileSync(path)
    writeFileSync(path,'export function assign() {}')
    const stale = memory('recall',dir,store,'calibration').stale
    score('changed source detected',stale.length===1,{invalidated:stale.length})
    writeFileSync(path,saved)
    const restored = await import(pathToFileURL(path).href+'?restored')
    const check = {team_id:1,active:true}
    restored.assign(check,2)
    const recoverySuccess = Number(readFileSync(path).equals(saved) && check.team_id===2 &&
      memory('recall',dir,store,'calibration').decision==='current')
    score('restored source and behavior',recoverySuccess,{team:check.team_id})
    const passed = results.filter(r=>r.pass).length
    const usage = process.cpuUsage(cpu)
    // Keep the original fixture ID for comparisons with pre-rename reports.
    return {suite:'hillclimb-fixtures-1',decision:passed===results.length?'pass':'fail',passed,total:results.length,
      metrics:{discoveryRecall:found/truth,rootCauseAccuracy:localized/cases.length,falsePositives:extra,
        regressionsCaught:caught/faults.length,mutationScore:clean.mutations.score,recoverySuccess,
        elapsedMs:Math.round(performance.now()-start),cpuMs:Math.round((usage.user+usage.system)/1000)},
      results,note:'Local synthetic calibration. Root-cause score measures unique top decision locations for supplied fields. No live agent, production or billing measurement.'}
  } finally { rmSync(scratch,{recursive:true,force:true}) }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const [flag,file] = process.argv.slice(2)
    if (process.argv.length!==2 && !(process.argv.length===4 && flag==='--against' && lstatSync(file).isFile()))
      throw new Error('Usage: benchmark [--against PREVIOUS.json]')
    const result=await benchmark()
    if (file) {
      const previous=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''))
      if(previous.suite!==result.suite || !Array.isArray(previous.results) ||
        JSON.stringify(previous.results.map(r=>r.name))!==JSON.stringify(result.results.map(r=>r.name)))
        throw new Error('Compare measurements from the same benchmark suite')
      result.regressions=result.results.filter((r,i)=>!r.pass && previous.results[i].pass).map(r=>r.name)
      result.delta=Object.fromEntries(Object.entries(result.metrics)
        .filter(([k,v])=>Number.isFinite(v) && Number.isFinite(previous.metrics[k]))
        .map(([k,v])=>[k,v-previous.metrics[k]]))
    }
    console.log(JSON.stringify(result,null,2))
    if(result.decision!=='pass') process.exitCode=1
  } catch(error) {
    console.log(JSON.stringify({decision:'pending',reason:error.message}))
    process.exitCode=2
  }
}
