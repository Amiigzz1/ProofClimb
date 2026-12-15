import test from 'node:test'
import assert from 'node:assert/strict'
import { minePatterns } from '../skills/proofclimb/scripts/patterns.mjs'

const lookup = (rows,steps)=>rows.find(r=>JSON.stringify(r.steps)===JSON.stringify(steps))

test('case support, overlapping occurrences and consecutive copies are distinct',()=>{
  const traces = [['a','a','a','a','a'],['a','a'],[],['a','a','b','a','a']]
  const rows = minePatterns(traces,{limit:256})
  assert.deepEqual(lookup(rows,['a','a']),{steps:['a','a'],support:3,count:7,repeats:2})
  assert.deepEqual(lookup(rows,['a','a','a']),{steps:['a','a','a'],support:1,count:3,repeats:1})
  assert.deepEqual(lookup(rows,['a']),{steps:['a'],support:3,count:11,repeats:5})
  assert.equal(lookup(rows,['b','b']),undefined)
  assert.equal(lookup(rows,Array(6).fill('a')),undefined)
  const split = minePatterns([['x','y'],['x','y']])
  assert.equal(lookup(split,['y','x']),undefined)
  assert.equal(lookup(split,['x','y']).repeats,1)
  assert.equal(lookup(minePatterns([['x','a','y']]),['x','y']),undefined)
})

test('cycle ranking preserves direct edges and longer blocks across case permutations',()=>{
  const traces = [['pay','print','wait','pay','print','wait','pay','print','wait'],
    ['pay','print','close'],Array.from({length:12},(_,i)=>'a'+i)]
  const rows = minePatterns(traces)
  assert.deepEqual(rows[0],{steps:['pay','print','wait'],support:1,count:3,repeats:3})
  assert.deepEqual(rows[1],{steps:['pay','print'],support:2,count:4,repeats:1})
  assert(lookup(rows,traces[2]))
  assert.equal(rows.length,32)
  assert.deepEqual(rows,minePatterns([...traces].reverse()))
  for (const limit of [0,1,2,7,12,20]) assert.deepEqual(minePatterns(traces,{limit}),rows.slice(0,limit))
  rows[0].steps[0] = 'changed'
  assert.equal(traces[0][0],'pay')
})

test('tokens are distinguished without treating punctuation or object keys as delimiters',()=>{
  const traces = [['a,b','c'],['a','b,c'],['__proto__','constructor'],['حدّث','راجع']]
  const rows = minePatterns(traces)
  for (const steps of traces) assert.deepEqual(lookup(rows,steps),{steps,support:1,count:1,repeats:1})
  assert.equal(rows.length,12)
})

test('all short binary traces agree with direct exhaustive counting',()=>{
  const traces = Array.from({length:64},(_,i)=>[...i.toString(2).padStart(6,'0')])
  const rows = minePatterns(traces,{limit:256})
  assert.equal(rows.length,126)
  for (let n=1;n<=6;n++) for (let i=0;i<2**n;i++) {
    const word = i.toString(2).padStart(n,'0')
    const steps = [...word]
    let support = 0, count = 0, repeats = 0
    for (const trace of traces) {
      const s = trace.join('')
      if (s.includes(word)) support++
      for (let j=0;j<s.length;j++) if (s.startsWith(word,j)) count++
      while (s.includes(word.repeat(repeats+1))) repeats++
    }
    assert.deepEqual(lookup(rows,steps),{steps,support,count,repeats})
  }
})

test('stay within input and output bounds and reject missing actions',()=>{
  assert.deepEqual(minePatterns([[],[]]),[])
  const traces = Array(256).fill(Array(64).fill('a'))
  const rows = minePatterns(traces)
  assert.equal(rows.length,12)
  assert.deepEqual(lookup(rows,['a']),{steps:['a'],support:256,count:16384,repeats:64})
  assert.equal(lookup(rows,Array(12).fill('a')).repeats,5)
  for (const input of [null,['a'],[[1]],[[null]],[['']],[[{}]],[[false]],[[undefined]],
    [['z'.repeat(129)]],[Array(1)],Array(257).fill([]),[Array(65).fill('a')]]) {
    assert.throws(()=>minePatterns(input),/trace/)
  }
  for (const limit of [-1,1.5,NaN,'2',257]) assert.throws(()=>minePatterns([],{limit}),/limit/)
})
