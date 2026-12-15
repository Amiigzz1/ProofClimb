// Offline example on the native Unicode implementation. Deliberately test
// an assumption about chunk boundaries before relying on it in a pipeline.
import { readFileSync } from 'node:fs'
import { studyPin, exploreEvidence } from '../../skills/proofclimb/scripts/adaptive.mjs'
import { learnRelations } from '../../skills/proofclimb/scripts/observations.mjs'
import { digest } from '../../skills/proofclimb/scripts/progress.mjs'

const inputs=Array.from({length:128},(_,i)=>['item '+i+'e',i===127?'\u0301':'!'])
const studies=[{
  id:'chunk',claim:'Normalizing two chunks separately preserves the normalized text',
  source:'Proposed text pipeline assumption',inputs,
  observe([a,b]) {
    return {left:a.normalize()+b.normalize(),right:(a+b).normalize(),features:['text']}
  }
}]
const options={seed:82}
const revision=digest([readFileSync(new URL(import.meta.url),'utf8'),process.versions])
const pin=studyPin(studies,revision,options)
const result=exploreEvidence(studies,revision,pin,options)
const rows=inputs.map((input,i)=>{
  const {left,right}=studies[0].observe(input)
  return {id:String(i),group:'item-'+i,values:{left,right}}
})
const inferred=learnRelations({discovery:rows.slice(0,64),validation:rows.slice(64)})
const {id,first,checked,remaining,reason,history}=result.results[0]
console.log(JSON.stringify({id,first,checked,remaining,reason,history,decision:result.decision,
  observation:first===null?null:studies[0].observe(inputs[first]),inferred},null,2))
