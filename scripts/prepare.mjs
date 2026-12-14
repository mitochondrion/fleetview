#!/usr/bin/env node
// `prepare`: emit dist/ with TypeScript from this package's lockfile, even when the checkout has no
// node_modules.
//
// Why it can't just be `tsc -p tsconfig.build.json`: `npm install -g github:costajohnt/fleetview`
// builds a temporary clone, and npm runs that clone's `prepare` with `npm_config_global=true`
// inherited from the outer command. That inner install is itself a global one, which installs
// nothing into the clone, so `prepare` ran with no node_modules at all. `tsc` then resolved to
// whatever was on PATH: a global TypeScript 6 failed with TS2688 (no @types/node) and TS5011 (no
// inferred rootDir), and with no global TypeScript the install died with "tsc: not found".
//
// An ordinary `npm install` / `npm ci` / publish has everything already, so that case just builds
// in place. When the checkout lacks the build dependencies, they are installed into a private
// scratch copy and only dist/ is moved back. Installing into the clone itself is not an option:
// the outer global install is still reifying that directory and prunes and races with whatever
// lands in its node_modules. The scratch build runs `npm ci` (the lockfile's TypeScript, not PATH's),
// with scripts off so it cannot recurse into `prepare`. node-pty is an optional dependency but is
// installed here anyway: the build needs its types.
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

// Tests pass a fixture root as argv[2] instead.
const root = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..')

// Throws on failure rather than exiting, so the scratch directory below is always cleaned up.
function run(cwd, command, args) {
  const { status, error } = spawnSync(command, args, { cwd, stdio: 'inherit' })
  if (error) throw new Error(`could not run ${command}: ${error.message}`)
  if (status !== 0) throw Object.assign(new Error(`${command} exited ${status}`), { status: status ?? 1 })
}

// Always the TypeScript installed beside the sources being built, by path — never PATH's.
function tsc(cwd) {
  run(cwd, process.execPath, [join(cwd, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.build.json'])
}

function buildInScratchCopy() {
  console.log('fleetview: building in a scratch directory (a git install has no build dependencies)')
  const work = mkdtempSync(join(tmpdir(), 'fleetview-build-'))
  try {
    for (const file of ['package.json', 'package-lock.json', 'tsconfig.json', 'tsconfig.build.json']) {
      cpSync(join(root, file), join(work, file))
    }
    cpSync(join(root, 'src'), join(work, 'src'), { recursive: true })
    // npm sets npm_execpath to its own CLI for every script it runs, which avoids a PATH lookup;
    // `npm` is only the fallback for running this by hand.
    const npmCli = process.env.npm_execpath
    const [command, prefix] = npmCli ? [process.execPath, [npmCli]] : ['npm', []]
    run(work, command, [
      ...prefix,
      'ci',
      // --global=false undoes the inherited npm_config_global=true, which is the whole problem.
      // --include=dev beats an omit=dev from the user's npmrc or NODE_ENV=production.
      '--global=false',
      '--include=dev',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
    ])
    tsc(work)
    rmSync(join(root, 'dist'), { recursive: true, force: true })
    cpSync(join(work, 'dist'), join(root, 'dist'), { recursive: true })
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

const haveBuildDeps =
  existsSync(join(root, 'node_modules', 'typescript', 'bin', 'tsc')) &&
  existsSync(join(root, 'node_modules', '@types', 'node', 'package.json'))

try {
  if (haveBuildDeps) tsc(root)
  else buildInScratchCopy()
} catch (error) {
  console.error(`fleetview: build failed: ${error.message}`)
  process.exit(error.status ?? 1)
}