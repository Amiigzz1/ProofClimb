import test from 'node:test'
import assert from 'node:assert/strict'
import { schedules, replaySchedule } from '../skills/proofclimb/scripts/schedules.mjs'

const pair = {east:['read','write'],west:['read','write']}
const edge = [['east',1],['west',0]]

function total(schedule) {
  const locals = new Map()
  let tally = 0
  for (const [i,token] of schedule.steps.entries()) {
    const owner = schedule.actors[i]
    if (token==='read') locals.set(owner,tally)
    else if (token==='write') tally = locals.get(owner)+1
    else if (token==='credit') tally++
    else assert.fail('unknown step')
  }
  return tally
}

test('separate reads and writes can lose a credit while atomic credits are preserved',()=>{
  const result = schedules(pair)
  assert.equal(result.complete,true)
  assert.equal(result.cases.length,6)
  assert.equal(result.cases.filter(c=>total(c)===1).length,4)
  assert.equal(new Set(result.cases.map(c=>c.actors.join(','))).size,6)
  const atomic = schedules({east:['credit'],west:['credit']})
  assert.deepEqual(atomic.cases.map(total),[2,2])
  const serial = schedules(pair,{maxSwitches:1})
  assert.equal(serial.complete,true)
  assert.deepEqual(serial.cases.map(total),[2,2])
  const ordered = schedules(pair,{before:[edge]})
  assert.deepEqual(ordered.cases.map(total),[2])
})

test('compare complete enumerations with permutations filtered only after generation',()=>{
  // Independent oracle. Enumerate distinct event positions, then remove invalid permutations.
  const workers = {a:['unpack','count'],b:['count','ship'],c:['ship','sign']}
  const all = []
  function permute(path,remaining) {
    if (!remaining.length) all.push(path)
    for (const i of remaining) permute(path.concat(i),remaining.filter(x=>x!==i))
  }
  permute([], [0,1,2,3,4,5])
  const names = Object.keys(workers)
  const event = i=>[names[Math.floor(i/2)],i%2]
  for (const edges of [[],[[0,3]],[[0,2],[3,5]],[[4,0],[1,3],[2,5]]]) {
    const required = [[0,1],[2,3],[4,5],...edges]
    const orders = all.filter(p=>required.every(([a,b])=>p.indexOf(a)<p.indexOf(b)))
      .map(p=>p.map(x=>event(x)[0]).join(''))
    for (let maxSwitches=0;maxSwitches<=5;maxSwitches++) {
      const expected = orders.filter(p=>[...p].filter((x,i)=>i && x!==p[i-1]).length<=maxSwitches).sort()
      const options = {maxSwitches,limit:256,before:edges.map(e=>e.map(event)),seed:0xffffffff}
      const report = schedules(workers,options)
      assert.equal(report.complete,true)
      assert.deepEqual(report.cases.map(c=>c.actors.join('')).sort(),expected)
      for (const c of report.cases) assert.deepEqual(replaySchedule(workers,c,options),c)
    }
  }
})

test('limits distinguish incomplete prefixes, complete enumeration and infeasible switch bounds',()=>{
  const first = schedules(pair,{budget:3})
  assert.equal(first.complete,false)
  assert.equal(first.stopped,'budget')
  assert.equal(first.spent,3)
  assert.deepEqual(first.cases,[])
  const two = schedules(pair,{limit:2})
  assert.equal(two.stopped,'limit')
  assert.deepEqual(two.cases.map(total),[2,1])
  assert.equal(two.cases.length,2)
  const all = schedules(pair)
  assert.equal(schedules(pair,{budget:all.spent,limit:6}).complete,true)
  const impossible = schedules(pair,{maxSwitches:0})
  assert.equal(impossible.complete,true)
  assert.equal(impossible.cases.length,0)
  const single = schedules({desk:['open']},{budget:1,limit:1})
  assert.equal(single.complete,true)
  assert.equal(single.cases[0].switches,0)
})

test('seeded samples are reproducible across input key order and keep actor progress separate',()=>{
  const items = Array.from({length:8},(_,i)=>['desk'+i,['read','change','save','end']])
  const actors = Object.fromEntries(items)
  const starts = new Set()
  for (const seed of [0,1,2,3,83,1000,0x7fffffff,0xffffffff]) {
    const options = {seed,limit:8,budget:256}
    const result = schedules(actors,options)
    const other = schedules(Object.fromEntries([...items].reverse()),options)
    assert.deepEqual(result,other)
    assert.equal(result.cases.length,8)
    assert.equal(new Set(result.cases.map(c=>c.actors[0])).size,8)
    starts.add(result.cases[0].actors[0])
    for (const c of result.cases) assert.deepEqual(replaySchedule(actors,c,options),c)
    result.cases[0].steps[0] = 'altered'
    assert.equal(actors[result.cases[0].actors[0]][0],'read')
  }
  assert.ok(starts.size>1)
})

test('replay rejects changed steps, actors, precedence, lengths and switch counts',()=>{
  const saved = schedules(pair,{before:[edge]}).cases[0]
  const replayed = replaySchedule(pair,saved)
  replayed.steps[0] = 'changed'
  assert.equal(saved.steps[0],'read')
  assert.throws(()=>replaySchedule(pair,saved,{before:[[...edge].reverse()]}),/diverged/)
  assert.throws(()=>replaySchedule(pair,saved,{maxSwitches:0}),/switches/)
  assert.throws(()=>replaySchedule({...pair,east:['open','write']},saved),/diverged/)
  assert.throws(()=>replaySchedule(pair,{...saved,actors:saved.actors.slice(1)}),/complete/)
  assert.throws(()=>replaySchedule(pair,{...saved,steps:[...saved.steps,'read']}),/complete/)
  assert.throws(()=>replaySchedule(pair,{...saved,actors:Array(4).fill('east')}),/diverged/)
  assert.throws(()=>replaySchedule(pair,{...saved,switches:2}),/switches/)
})

test('reject malformed constraints and cycles even when the budget would hide them',()=>{
  const cycle = [[['east',1],['west',0]],[['west',1],['east',0]]]
  assert.throws(()=>schedules(pair,{budget:1,before:cycle}),/Cyclic/)
  assert.throws(()=>schedules(pair,{before:[[['east',1],['east',0]]]}),/Cyclic/)
  for (const actors of [null,[],{}, {east:[]},{east:Array(1)},{east:['?']},{east:Array(33).fill('ok')},
    Object.fromEntries(Array.from({length:9},(_,i)=>['a'+i,['go']]))]) assert.throws(()=>schedules(actors))
  for (const options of [{limit:0},{limit:257},{budget:0},{budget:65537},{maxSwitches:-1},
    {maxSwitches:32},{seed:1.5},{seed:2**32},{unknown:true},{before:null},{before:Array(129).fill(edge)},
    {before:[[['east',2],['west',0]]]},{before:[[['absent',0],['east',0]]]},{before:[[0,1]]}])
    assert.throws(()=>schedules(pair,options))
})
