#!/usr/bin/env node
// Runs after `tsc` in `npm run build`: sets the executable bit on every `bin` entry.
//
// tsc emits dist/preflight.js as 0644 (it keeps no mode from the source), and the global
// `fleetview` is a symlink to that file when installed with `npm install -g .` or `npm link`. npm
// only chmods the target at the moment it links the bin, so anything that recreates dist/ afterward
// — `rm -rf dist && npm run build`, a clean checkout whose `prepare` runs after the link, the
// "re-run `npm run build` after editing src/" step in AGENTS.md — leaves a bin that fails with
// "Permission denied". Registry installs are unaffected (npm normalizes bin modes on install), which
// is why only local builds hit it.
import { chmodSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

// Tests pass a fixture root as argv[2] instead.
const root = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..')
const { name, bin } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

// `bin` is either a path or a { command: path } map.
const targets = typeof bin === 'string' ? [bin] : Object.values(bin ?? {})

for (const target of targets) {
  try {
    chmodSync(join(root, target), 0o755)
  } catch (error) {
    // A bin entry the build did not emit is a broken package, not something to skip quietly.
    console.error(`${name}: could not make ${target} executable (${error.code})`)
    process.exit(1)
  }
}
