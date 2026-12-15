import { effects } from '../../skills/proofclimb/scripts/effects.mjs'
import { pathToFileURL } from 'node:url'

export const relations=[
  {from:'bins',field:'store',to:'stores'},
  {from:'items',field:'bin',to:'bins'},
  {from:'labels',field:'item',to:'items'}
]
export function example(){
  const before={
    stores:[{id:1},{id:2}],
    bins:[{id:3,store:1},{id:4,store:2}],
    items:[{id:5,bin:3},{id:6,bin:4}],
    labels:[{id:7,item:5,aisle:'A'}]
  }
  const after=structuredClone(before)
  after.bins[0].store=2
  after.labels[0].aisle='B'
  return [{id:'move',kind:'transfer',root:{table:'bins',id:3},before,after,
    checks:[{name:'other bin unchanged',pass:after.bins[1].store===2}],
    events:[{service:'catalog',action:'refresh',correlation:'move'}],rollback:true}]
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  const second=example()
  const result=effects(example(),second,relations)
  second[0].events.push({...second[0].events[0]})
  console.log(JSON.stringify({result,duplicate:effects(example(),second,relations)}))
}
