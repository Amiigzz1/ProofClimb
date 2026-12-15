// Expand a declared business cycle without learning from candidate results.
import { need } from './progress.mjs'
import { label, shape } from './witness.mjs'

export function workflows({actions,motifs},add) {
  if (motifs === undefined) return
  need(Array.isArray(motifs) && motifs.length>=1 && motifs.length<=8,'Declare one to eight workflows')
  const ids = new Set(), allowed = new Set(actions)
  const names = ['setup','cycle','reset','handoff','undo','readers','delays','finish']
  for (const workflow of motifs) {
    shape(workflow,['id',...names],'workflow')
    const {id,setup,cycle,reset,handoff,undo,readers,delays,finish} = workflow
    need(label(id) && !ids.has(id),'Use distinct workflow IDs')
    ids.add(id)
    for (const name of names) {
      const list = workflow[name]
      need(Array.isArray(list) && list.length<=(name==='delays' ? 3 : 8) &&
        list.every(token=>allowed.has(token)),'Use known workflow actions within the sequence limits')
    }
    need(cycle.length && new Set(delays).size===delays.length,'Give a nonempty cycle and distinct delays')

    // Keep at least one action on each side of the save point.
    const source = 'flow-'+id
    const start = setup.concat(cycle)
    const end = finish.concat(readers)
    function probe(method,before,after) {
      if (!before.length || !after.length) return
      need(before.length<=32 && after.length<=32,'Split long workflow probes at 32 actions on either side')
      add(source,method,before,after)
    }
    probe('settle',start,end)
    probe('twice',start.concat(reset),cycle.concat(end))
    if (reset.length) probe('second-period',start.concat(finish,reset),cycle.concat(end))
    probe('stack',start,cycle.concat(end))
    if (cycle.length>1) {
      probe('partial',start.slice(0,-1),end)
      probe('first-only',setup.concat(cycle[0]),end)
    }
    if (handoff.length) {
      probe('owner-change',start.concat(handoff),end)
      probe('other-owner',setup.concat(handoff),cycle.concat(end))
      probe('split-owner',setup.concat(cycle[0],handoff),cycle.slice(1).concat(end))
      if (undo.length) {
        probe('reverse-after-move',start.concat(handoff),undo.concat(readers))
        probe('reverse-payment',start.concat(finish,handoff),undo.concat(readers))
        probe('reverse-before-move',start.concat(undo),handoff.concat(readers))
      }
    }
    if (undo.length) {
      probe('undo',start,undo.concat(readers))
      probe('retry-undo',start.concat(undo),undo.concat(readers))
    }
    for (const delay of delays) {
      probe('on-boundary',start.concat(delay),end)
      probe('past-boundary',start.concat(delay,delay),end)
      probe('before-boundary',setup.concat(delay),cycle.concat(end))
      if (handoff.length) probe('late-handoff',start.concat(delay,handoff),end)
      for (const next of delays) {
        probe('accumulate',start.concat(cycle,delay),[next,...end])
      }
    }
  }
}
