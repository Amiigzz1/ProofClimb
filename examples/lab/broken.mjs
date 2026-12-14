import spec from './passing.mjs'
import { replaceSource } from '../../skills/proofclimb/scripts/lab-mutants.mjs'

// This candidate appears correct until someone moves while holding a loan, then receives a reminder.
const candidate = replaceSource(new URL('./library.mjs', import.meta.url), 'events.push(desk)', 'events.push(issuer)')
export default { ...spec, candidate }
