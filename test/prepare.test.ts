import { test, expect, afterEach } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

// The `prepare` script that emits dist/. Its job is the git-install case — `npm install -g
// github:…` runs it in a clone that has no node_modules — so the cases run it as a child process
// against a fixture root (argv[2]) with a stub `tsc` and a stub npm (npm_execpath), recording where
// the build ran instead of compiling anything.
const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'prepare.mjs')

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

// A stub tsc: writes dist/out.js containing the directory it ran in and its arguments.
const stubTsc = `
const fs = require('node:fs')
fs.mkdirSync('dist', { recursive: true })
fs.writeFileSync('dist/out.js', JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }))
process.exit(Number(process.env.STUB_TSC_EXIT ?? 0))
`

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'fleetview-prepare-'))
  roots.push(root)
  for (const file of ['package.json', 'package-lock.json', 'tsconfig.json', 'tsconfig.build.json']) {
    writeFileSync(join(root, file), '{}')
  }
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'src', 'cli.ts'), '')
  return root
}

function installBuildDeps(dir: string) {
  mkdirSync(join(dir, 'node_modules', 'typescript', 'bin'), { recursive: true })
  writeFileSync(join(dir, 'node_modules', 'typescript', 'bin', 'tsc'), stubTsc)
  mkdirSync(join(dir, 'node_modules', '@types', 'node'), { recursive: true })
  writeFileSync(join(dir, 'node_modules', '@types', 'node', 'package.json'), '{}')
}

// A stub npm: records its argv and cwd, then "installs" the build dependencies into its cwd.
function stubNpm(root: string) {
  const npm = join(root, 'stub-npm.cjs')
  writeFileSync(
    npm,
    `
const fs = require('node:fs')
const path = require('node:path')
fs.writeFileSync(${JSON.stringify(join(root, 'npm-call.json'))}, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2), global: process.env.npm_config_global }))
fs.mkdirSync('node_modules/typescript/bin', { recursive: true })
fs.writeFileSync('node_modules/typescript/bin/tsc', ${JSON.stringify(stubTsc)})
`,
  )
  return npm
}

const run = (root: string, env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [script, root], { encoding: 'utf8', env: { ...process.env, ...env } })

test('with build dependencies present it builds in place and installs nothing', () => {
  const root = fixture()
  installBuildDeps(root)
  const result = run(root, { npm_execpath: join(root, 'does-not-exist.js') })
  expect(result.status).toBe(0)
  const out = JSON.parse(readFileSync(join(root, 'dist', 'out.js'), 'utf8'))
  expect(out.cwd).toBe(root)
  expect(out.args).toEqual(['-p', 'tsconfig.build.json'])
})

test('a git install with no node_modules builds in a scratch copy and only moves dist back', () => {
  const root = fixture()
  mkdirSync(join(root, 'dist'))
  writeFileSync(join(root, 'dist', 'stale.js'), '')
  // The inherited global flag is the cause of the bug this script exists for.
  const result = run(root, { npm_execpath: stubNpm(root), npm_config_global: 'true' })
  expect(result.status).toBe(0)

  const npm = JSON.parse(readFileSync(join(root, 'npm-call.json'), 'utf8'))
  // A lockfile install, not into the clone, with the global flag undone and scripts off (a
  // `prepare` in the scratch copy would recurse), dev dependencies forced on.
  expect(npm.cwd).not.toBe(root)
  expect(npm.args).toEqual(
    expect.arrayContaining(['ci', '--global=false', '--include=dev', '--ignore-scripts']),
  )
  const out = JSON.parse(readFileSync(join(root, 'dist', 'out.js'), 'utf8'))
  expect(out.cwd).toBe(npm.cwd) // tsc ran where the dependencies were installed
  expect(out.args).toEqual(['-p', 'tsconfig.build.json'])

  expect(existsSync(join(root, 'dist', 'stale.js'))).toBe(false)
  expect(existsSync(join(root, 'node_modules'))).toBe(false) // the clone itself is left alone
  expect(existsSync(npm.cwd)).toBe(false) // scratch directory cleaned up
})

test('a failing tsc fails the script, and the scratch directory is still removed', () => {
  const root = fixture()
  const result = run(root, { npm_execpath: stubNpm(root), STUB_TSC_EXIT: '3' })
  expect(result.status).toBe(3)
  const npm = JSON.parse(readFileSync(join(root, 'npm-call.json'), 'utf8'))
  expect(existsSync(npm.cwd)).toBe(false)
  expect(existsSync(join(root, 'dist'))).toBe(false)
})
