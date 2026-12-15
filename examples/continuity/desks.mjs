// Synthetic offline example. Moving a ticket must not move a desk's earned credit.
export function desks(version) {
  const initial = () => ({desk:'west',paused:false,credit:[0,0],payout:0,events:[]})
  function step(s,action) {
    s.events.push(action)
    if (action === 'pause') s.paused = true
    if (action === 'resume') s.paused = false
    const index = s.desk === 'west' ? 0 : 1
    if (action === 'stamp' && !s.paused && version !== 'old') s.credit[index]++
    if (action === 'move') {
      s.desk = index ? 'west' : 'east'
      if (version === 'misassigned') s.credit.reverse()
    }
    if (action === 'settle' && !s.paused) s.payout = s.credit[index]
    return {state:s,effect:action}
  }
  return {
    initial,step,
    snapshot:s=>JSON.stringify(s),
    resume:bytes=>JSON.parse(bytes),
    log:s=>s.events,
    rebuild:events=>events.reduce((s,a)=>step(s,a).state,initial()),
    observe:(s,effect)=>({
      desk:s.desk,paused:s.paused,payout:s.payout,
      credit:effect==='west' ? s.credit[0] : effect==='east' ? s.credit[1] : s.credit[0]+s.credit[1]
    })
  }
}
