import library from './library.mjs'
import { replaceSource } from '../../skills/proofclimb/scripts/lab-mutants.mjs'

const source = new URL('./library.mjs', import.meta.url)
function reference() {
  const state = { desk: 'west', receipt: null, reminders: [] }
  return action => {
    switch (action) {
      case 'lend': state.receipt = state.desk; break
      case 'move': state.desk = state.desk === 'east' ? 'west' : 'east'; break
      case 'notify': if (state.receipt) state.reminders.push(state.desk); break
      case 'return': state.receipt = null; break
    }
    return structuredClone(state)
  }
}

export default {
  seed: 24, runs: 32, steps: 8,
  actions: ['lend', 'return', 'move', 'notify', 'refresh'],
  enabled(path) {
    const open = path.lastIndexOf('lend') > path.lastIndexOf('return')
    return ['move', 'notify', 'refresh', open ? 'return' : 'lend']
  },
  examples: [['lend', 'refresh', 'move', 'refresh', 'notify', 'return']],
  baseline: reference, candidate: library,
  controls: {
    'active-loan': ({ after, path }) =>
      (after.receipt !== null) === (path.lastIndexOf('lend') > path.lastIndexOf('return'))
  },
  properties: {
    'one-message-per-active-notification': ({ after, path }) => {
      let active = false, count = 0
      for (const action of path) {
        if (action === 'lend') active = true
        if (action === 'return') active = false
        if (action === 'notify' && active) count++
      }
      return count === after.reminders.length
    }
  },
  mutants: {
    'rewrite-history': replaceSource(source, 'receipt: issuer', 'receipt: issuer && desk'),
    'notify-old-desk': replaceSource(source, 'events.push(desk)', 'events.push(issuer)'),
    'duplicate-reminder': replaceSource(source, 'events.push(desk)', 'events.push(desk, desk)')
  }
}
