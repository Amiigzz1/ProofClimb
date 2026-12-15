import test from 'node:test'
import assert from 'node:assert/strict'
import { checkTimeline } from '../skills/proofclimb/scripts/timeline.mjs'

const done = row=>row==='done'
const eventually = {id:'finish',kind:'eventually',test:done}
const until = {id:'guard',kind:'until',test:done,hold:row=>row==='wait'}
const response = {id:'receipt',kind:'response',when:x=>x.send===true,test:x=>x.ok===true,key:x=>x.id}
const first = (rows,rule,closed=false)=>checkTimeline(rows,[rule],{closed}).results[0]

test('check the opening, stop strong until at its witness and respect inclusive deadlines',()=>{
  assert.equal(first(['done','cancel'],until).status,'satisfied')
  assert.equal(first(['wait','wait','done','cancel'],{...until,within:2}).status,'satisfied')
  assert.deepEqual(first(['wait','cancel','done'],until).violations,[{start:0,at:1}])
  assert.equal(first(['wait'],until).status,'pending')
  assert.deepEqual(first(['wait'],until,true).violations,[{start:0,at:0}])
  assert.deepEqual(first(['wait','wait','done'],{...until,within:1}).violations,[{start:0,at:1}])
  assert.equal(first(['wait','done'],{...eventually,within:1}).status,'satisfied')
  assert.equal(first(['wait'],eventually).status,'pending')
  assert.equal(first(['wait'],eventually,true).status,'violated')
  assert.deepEqual(first(['wait','wait','done'],{...eventually,within:1}).violations,[{start:0,at:1}])
})

test('check all observations, including failures outside other rules and unexercised triggers',()=>{
  const always = {id:'ready',kind:'always',test:row=>row.ready}
  const rows = [{ready:false},{ready:true},{ready:false}]
  const bad = checkTimeline(rows,[always,response])
  assert.equal(bad.decision,'violated')
  assert.deepEqual(bad.results[0].violations,[{start:0,at:0},{start:2,at:2}])
  assert.equal(bad.results[0].triggers,3)
  assert.equal(bad.results[1].status,'unexercised')
  assert.equal(checkTimeline(rows,[response],{closed:true}).decision,'review')
  assert.equal(checkTimeline([rows[1]],[always]).decision,'satisfied')
})

test('use a later response for the same entity with a global inclusive deadline',()=>{
  const a = {id:'red',send:true}, b = {id:'blue',send:true}
  const rows = [a,b,{id:'red',ok:true},{},a,{id:'blue',ok:true}]
  const answer = checkTimeline(rows,[{...response,within:2}])
  assert.deepEqual(answer,{decision:'violated',results:[
    {id:'receipt',kind:'response',status:'violated',triggers:3,
      violations:[{start:1,at:3}],pending:[4]}
  ]})
  assert.deepEqual(first(rows,{...response,within:2},true).violations,[{start:1,at:3},{start:4,at:5}])
  assert.deepEqual(first(rows,response).pending,[4])
  assert.equal(first([a,a,{id:'red',ok:true}],response,true).status,'satisfied')
  assert.equal(first([a,{id:'blue',ok:true}],response,true).status,'violated')
  assert.equal(JSON.stringify(answer).includes('red'),false)
})

test('a match can finish a previous obligation and start a new one at the same index',()=>{
  const next = {id:'immediate',kind:'next',when:r=>r.includes('s'),test:r=>r.includes('t')}
  assert.deepEqual(first(['s','st'],next).pending,[1])
  assert.equal(first(['s','st','t'],next,true).status,'satisfied')
  assert.deepEqual(first(['st'],next,true).violations,[{start:0,at:0}])
  assert.deepEqual(first(['s','','t'],next).violations,[{start:0,at:1}])
  assert.equal(checkTimeline(['st'],[next]).decision,'review')
})

test('compare keyed deadlines to an independent forward scan on every short event sequence',()=>{
  const events = [{send:true,id:'a'},{send:true,id:'b'},{ok:true,id:'a'},{ok:true,id:'b'}]
  for (let i=0;i<256;i++) {
    const rows = [...i.toString(4).padStart(4,'0')].map(n=>events[n])
    for (const closed of [true,false]) {
      const misses = [], pending = []
      for (const [start,row] of rows.entries()) {
        if (!row.send || rows.slice(start+1,start+3).some(r=>r.ok && r.id===row.id)) continue
        if (!closed && start+2>=rows.length) pending.push(start)
        else misses.push({start,at:Math.min(start+2,rows.length-1)})
      }
      const result = first(rows,{...response,within:2},closed)
      assert.deepEqual(result.violations,misses)
      assert.deepEqual(result.pending,pending)
    }
  }
})

test('reject malformed inputs, invalid combinations, nonboolean and unstable callbacks',()=>{
  const rules = [until]
  for (const rows of [[],Array(4097).fill(0),[undefined],[{d:NaN}],Array(1),Array(20).fill('a'.repeat(60000))])
    assert.throws(()=>checkTimeline(rows,rules))
  for (const bad of [[],[until,until],Array(65).fill(eventually),Array(1),[null]]) {
    assert.throws(()=>checkTimeline(['wait'],bad))
  }
  for (const bad of [{...until,id:''},{...until,hold:null},{...until,test:()=>1},
    {...until,kind:'maybe'},{...eventually,key:String},{...response,key:()=>''},
    {...response,key:()=>1},{...response,key:()=>''.padEnd(129)},{...response,when:null},
    {...response,kind:'next',within:2},{...eventually,within:0},{...eventually,within:1.5},
    {...eventually,within:4097},{...until,hold:()=>Promise.resolve(true)}]) {
    assert.throws(()=>first([{send:true}],bad))
  }
  for (const options of [null,[],{closed:1},{typo:true}]) assert.throws(()=>checkTimeline([0],rules,options))
  let v = false
  assert.throws(()=>first([0],{...eventually,test:()=>v=!v}),/Unstable/)
})

test('changing a detached row does not change subsequent checks or supplied observations',()=>{
  const observations = [{actor:{active:true}}]
  const mutating = {...eventually,test:row=>{row.actor.active=false;return true}}
  const active = {id:'active',kind:'always',test:row=>row.actor.active}
  assert.equal(checkTimeline(observations,[mutating,active]).decision,'satisfied')
  assert.equal(observations[0].actor.active,true)
})
