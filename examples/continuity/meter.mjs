// Offline example. An old meter records elapsed ticks and retains its zeroes.
// A new bonus changes the balance and must also survive the monthly reset.
export function meter(version) {
  const initial = () => ({ used: 0, paused: false, credit: 0, reset: false, log: [] })
  function step(s, action) {
    s.log.push(action)
    if (action === 'pause') s.paused = true
    if (action === 'resume') s.paused = false
    if (action === 'tick' && !s.paused) s.used++
    if (action === 'bonus' && !s.paused && version !== 'old') s.credit++
    if (action === 'reset') {
      s.used = 0
      s.reset = true
      if (version === 'lost-credit') s.credit = 0
    }
    return { state: s, effect: action }
  }
  return {
    initial, step,
    snapshot: s => JSON.stringify(s),
    log: s => s.log,
    resume: bytes => JSON.parse(bytes),
    rebuild: events => events.reduce((s, a) => step(s, a).state, initial()),
    observe: s => ({
      used: s.used, paused: s.paused, balance: s.credit,
      'after-reset': s.reset ? s.credit : null
    })
  }
}
