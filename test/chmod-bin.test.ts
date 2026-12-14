import { test, expect, afterEach } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

// The step of `npm run build` that restores the bin's executable bit after tsc emits it as 0644.
// A side-effect script, so each case runs it as a child process against a fixture root (argv[2]).
const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'chmod-bin.mjs')

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture(bin: unknown, files: Record<string, number>) {
  const root = mkdtempSync(join(tmpdir(), 'fleetview-chmod-bin-'))
  roots.push(root)
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'fixture', bin }))
  for (const [file, mode] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), '#!/usr/bin/env node\n', { mode })
  }
  return root
}

const run = (root: string) => spawnSync(process.execPath, [script, root], { encoding: 'utf8' })
const mode = (root: string, file: string) => statSync(join(root, file)).mode & 0o777

test('a 0644 bin entry gets the executable bit, as tsc leaves it', () => {
  const root = fixture({ fleetview: 'dist/preflight.js' }, { 'dist/preflight.js': 0o644 })
  expect(run(root).status).toBe(0)
  expect(mode(root, 'dist/preflight.js')).toBe(0o755)
})

test('every entry of a bin map is fixed, and unrelated files are left alone', () => {
  const root = fixture(
    { a: 'dist/a.js', b: 'dist/b.js' },
    { 'dist/a.js': 0o644, 'dist/b.js': 0o600, 'dist/other.js': 0o644 },
  )
  expect(run(root).status).toBe(0)
  expect(mode(root, 'dist/a.js')).toBe(0o755)
  expect(mode(root, 'dist/b.js')).toBe(0o755)
  expect(mode(root, 'dist/other.js')).toBe(0o644)
})

test('a string-form bin is fixed too', () => {
  const root = fixture('dist/cli.js', { 'dist/cli.js': 0o644 })
  expect(run(root).status).toBe(0)
  expect(mode(root, 'dist/cli.js')).toBe(0o755)
})

test('an already-executable bin is a no-op', () => {
  const root = fixture({ fleetview: 'dist/preflight.js' }, { 'dist/preflight.js': 0o755 })
  expect(run(root).status).toBe(0)
  expect(mode(root, 'dist/preflight.js')).toBe(0o755)
})

test('a bin entry the build did not emit fails the build', () => {
  const root = fixture({ fleetview: 'dist/preflight.js' }, {})
  const result = run(root)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('dist/preflight.js')
})

test('a package with no bin is a no-op', () => {
  const root = fixture(undefined, {})
  expect(run(root).status).toBe(0)
})
