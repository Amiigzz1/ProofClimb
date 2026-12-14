#!/usr/bin/env node
// Copy just the skill. Refuse to merge into an existing installation.
import { cpSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const source = fileURLToPath(new URL('./skills/proofclimb/', import.meta.url))
const home = resolve(process.env.CODEX_HOME || join(homedir(), '.codex'))
const destination = join(home, 'skills', 'proofclimb')

if (process.argv.length !== 2) {
  console.error('Usage: node install.mjs   (honors CODEX_HOME)')
  process.exitCode = 2
} else {
  try {
    mkdirSync(join(home, 'skills'), { recursive: true })
    mkdirSync(destination)
    cpSync(source, destination, { recursive: true, force: false, errorOnExist: true })
    console.log('Installed ProofClimb at ' + destination)
  } catch (error) {
    console.error(error.code === 'EEXIST'
      ? 'Destination already exists. Review your local copy before updating: ' + destination
      : error.message)
    process.exitCode = 1
  }
}
