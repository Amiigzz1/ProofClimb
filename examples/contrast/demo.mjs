// A two-row page can split a tie. Check the whole traversal in both directions.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { contrast } from '../../skills/proofclimb/scripts/contrast.mjs'
import { digest } from '../../skills/proofclimb/scripts/progress.mjs'

const domain = {
  schema_version:'1', budget:24,
  axes:{direction:['ascending','descending'],order:['normal','reversed'],pageSize:[1,2,4],tied:[true,false]}
}
const expected = ({direction,tied}) => direction === 'ascending'
  ? ['a','b','c','d'] : tied ? ['d','b','c','a'] : ['d','c','b','a']

function readPages({direction,order,pageSize,tied},fixed) {
  const rows = [['a',1],['b',2],['c',tied ? 2 : 3],['d',4]]
  if (order === 'reversed') rows.reverse()
  const keys = [], sign = direction === 'ascending' ? 1 : -1
  for (let start=0; start<rows.length; start+=pageSize) {
    const sorted = rows.slice().sort(([a,x],[b,y]) => {
      if (x !== y) return sign * (x-y)
      if (!fixed && start === 0) return 0
      return a < b ? -1 : a > b ? 1 : 0
    })
    keys.push(...sorted.slice(start,start+pageSize).map(item => item[0]))
  }
  return keys
}

const dir = mkdtempSync(join(tmpdir(),'contrast-demo-'))
try {
  function write(name,value) {
    const file = join(dir,name+'.json')
    writeFileSync(file,JSON.stringify(value))
    return file
  }
  const file = write('domain',domain)
  const plan = contrast('generate',file)
  function record(name,metadata,measure) {
    const values = Object.fromEntries(plan.cases.map(c => [c.id,measure(c.input)]))
    return write(name,{plan_sha256:plan.plan_sha256,...metadata,values})
  }
  const truth = record('expected',{authority:'Equal ranks always use ascending ID'},expected)
  function check(fixed) {
    const seen = record(fixed ? 'after' : 'before',{revision:digest([String(readPages),fixed])},
      input => readPages(input,fixed))
    return contrast('check',file,truth,seen)
  }
  const before = check(false), after = check(true)
  assert.equal(before.decision,'mismatch')
  assert.equal(before.failed.length,4)
  assert.equal(after.decision,'matched')
  assert.equal(after.passed.length,24)
  console.log(JSON.stringify({cases:plan.cases.length,before:before.failed,after:after.decision,
    failedInputs:plan.cases.filter(c => before.failed.includes(c.id)).map(c => c.input)},null,2))
} finally {
  rmSync(dir,{recursive:true,force:true})
}
