import React from 'react'
import { test, expect, vi, afterEach } from 'vitest'
import { waitFor } from './helpers.ts'
import { render as inkRender } from 'ink-testing-library'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { App } from '../src/app.ts'
import { makePersistSeen } from '../src/cli.ts'
import { loadSeen, saveSeen } from '../src/seen-store.ts'
import type { SeenMap } from '../src/seen-store.ts'

// Edge cases for the seen.json write skip (#297): the persist flush in app.ts serialises
// [snapshot, seededProjectKeys] and does nothing when that equals what THIS mount last wrote. Every
// test uses a real temp dir and the real makePersistSeen / saveSeen / loadSeen, and asserts what
// should be true; a test that fails is a demonstrated gap.
//
// Timing: projectPollMs is tiny, so a listing (and a store notify) lands every ~20ms and the 1s
// coalescing timer re-arms continuously. The fixtures pin `time.updated`, so every snapshot is
// identical and only the skip decides whether a write happens.

const live: any[] = []
afterEach(() => {
  for (const i of live.splice(0)) i.unmount()
})

const ALPHA = { id: 'a-1', worktree: '/x/alpha', vcs: 'git', time: { created: 1, updated: 1000 } }
const BETA = { id: 'b-1', worktree: '/x/beta', vcs: 'git', time: { created: 1, updated: 1000 } }
const server = { host: '127.0.0.1', port: 4900 }

function makeClient(projects: () => any[], sessions: (dir: string) => any[]) {
  return {
    listProjects: vi.fn(() => Promise.resolve(projects())),
    listSessions: vi.fn((dir?: string) => Promise.resolve(sessions(String(dir ?? '')))),
    createSession: vi.fn(() => Promise.resolve({ id: 's9' })),
    promptAsync: vi.fn(() => Promise.resolve({})),
    renameSession: vi.fn(() => Promise.resolve({})),
    deleteSession: vi.fn(() => Promise.resolve({})),
    listMessages: vi.fn(() => Promise.resolve([])),
    sessionStatus: vi.fn(() => Promise.resolve({})),
    listPermissions: vi.fn(() => Promise.resolve([])),
    listQuestions: vi.fn(() => Promise.resolve([])),
    abortSession: vi.fn(() => Promise.resolve({})),
    respondPermission: vi.fn(() => Promise.resolve({})),
    forkSession: vi.fn(() => Promise.resolve({})),
    runShell: vi.fn(() => Promise.resolve({})),
    respondQuestion: vi.fn(() => Promise.resolve({})),
    listWorktrees: vi.fn(() => Promise.resolve([])),
    createWorktree: vi.fn(() => Promise.resolve(null)),
  }
}

const rosterOf = (...ms: [string, string][]) => ({
  groupBy: 'state' as const,
  sessions: ms.map(([worktree, id]) => ({ worktree, id, addedAt: 1 })),
  collapsed: [],
})

// One App instance wired like cli.ts wires it: seen read from the file at mount, the real
// makePersistSeen merging onto that read, and the real saveSeen underneath (counted, and
// optionally made to fail).
function mount(file: string, opts: { projects?: () => any[]; sessions?: (dir: string) => any[]; roster?: any; failSaves?: () => boolean; seen?: SeenMap } = {}) {
  const client = makeClient(opts.projects ?? (() => [ALPHA]), opts.sessions ?? ((dir) => (dir === '/x/alpha' ? [{ id: 's1', title: 'alpha work', time: { updated: 5_000 } }] : [])))
  const counters = { saves: 0, failed: 0 }
  const countingSave = (f: string, m: SeenMap) => {
    if (opts.failSaves?.()) {
      counters.failed++
      throw Object.assign(new Error('EIO: simulated'), { code: 'EIO' })
    }
    counters.saves++
    return saveSeen(f, m)
  }
  const seen = opts.seen ?? loadSeen(file)
  const persistSeen = makePersistSeen({ seen, saveSeen: countingSave, seenFile: file })
  const instance: any = inkRender(
    React.createElement(App, {
      client,
      server,
      connectEventsImpl: vi.fn(() => ({ done: Promise.resolve(), stop: vi.fn() })),
      ensureServerImpl: vi.fn(() => Promise.resolve({ ok: true, server })),
      serverReady: true,
      roster: opts.roster ?? rosterOf(['/x/alpha', 's1']),
      persistRoster: vi.fn(),
      resyncMs: 0,
      dirExistsImpl: () => true,
      onAction: vi.fn(),
      seen,
      persistSeen,
      projectPollMs: 20,
    } as any),
  )
  live.push(instance)
  const frame = () => (instance.lastFrame() ?? '').replace(/\x1b\[[0-9;]*m/g, '')
  return { client, counters, frame, unmount: () => instance.unmount() }
}

const dir = () => mkdtempSync(join(tmpdir(), 'fleetview-seen-skip-'))
const read = (file: string): SeenMap => JSON.parse(readFileSync(file, 'utf8'))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
// Two full flush windows (1s coalescing each) plus slack: long enough that an instance that was
// going to rewrite the file has done so.
const IDLE_MS = 3_000

test('1. an idle instance rewrites seen.json after another process deletes it', async () => {
  const file = join(dir(), 'seen.json')
  const a = mount(file)
  await waitFor(() => a.frame().includes('alpha work'))
  await waitFor(() => existsSync(file))
  rmSync(file)
  await sleep(IDLE_MS)
  expect(a.client.listSessions.mock.calls.length).toBeGreaterThan(20) // it kept relisting, so the store kept notifying
  expect(existsSync(file)).toBe(true)
  expect(read(file)['/x/alpha:s1']).toBeDefined()
})

test('2a. an idle instance restores its entries after another writer overwrites the file with {}', async () => {
  const file = join(dir(), 'seen.json')
  const a = mount(file)
  await waitFor(() => existsSync(file))
  expect(read(file)['/x/alpha:s1']).toBeDefined()
  writeFileSync(file, '{}')
  await sleep(IDLE_MS)
  expect(read(file)['/x/alpha:s1']).toBeDefined()
  expect(a.counters.saves).toBeGreaterThan(1)
})

test('2b. an idle instance restores its entries after another writer prunes them', async () => {
  const file = join(dir(), 'seen.json')
  const a = mount(file)
  await waitFor(() => existsSync(file))
  // Another writer keeps its own key but drops this instance's.
  writeFileSync(file, JSON.stringify({ '/x/other:o1': { updated: 1, hasRun: true } }))
  await sleep(IDLE_MS)
  expect(read(file)['/x/alpha:s1']).toBeDefined()
})

test('3. two instances sharing one seen.json, different projects: neither side ends up missing its entries once both are idle', async () => {
  const file = join(dir(), 'seen.json')
  const betaSessions = (d: string) => (d === '/x/beta' ? [{ id: 'b1', title: 'beta work', time: { updated: 7_000 } }] : [])
  // A mounts first and writes {A}. B mounts after, with the file already holding A's entry, writes
  // {A,B}. Then A is idle with an unchanged snapshot. Order of writes is made explicit below by
  // wiping the file between them, which is what two instances with different mount-time reads
  // look like when one of them is behind.
  const a = mount(file)
  await waitFor(() => existsSync(file))
  rmSync(file) // B starts from nothing, as when the two instances were started on a clean state dir
  const b = mount(file, { projects: () => [BETA], sessions: betaSessions, roster: rosterOf(['/x/beta', 'b1']) })
  await waitFor(() => b.frame().includes('beta work'))
  await sleep(IDLE_MS)
  const final = read(file)
  expect(Object.keys(final)).toContain('/x/beta:b1')
  expect(Object.keys(final)).toContain('/x/alpha:s1') // A is still running with this entry in its snapshot
  void a
})

test('4. a corrupt file set aside by another process\'s loadSeen is recreated by the idle instance', async () => {
  const file = join(dir(), 'seen.json')
  const a = mount(file)
  await waitFor(() => existsSync(file))
  writeFileSync(file, '{ not json')
  expect(loadSeen(file)).toEqual({}) // the other process starts: renames the file to seen.json.corrupt
  expect(existsSync(file)).toBe(false)
  expect(existsSync(`${file}.corrupt`)).toBe(true)
  await sleep(IDLE_MS)
  expect(existsSync(file)).toBe(true)
  expect(read(file)['/x/alpha:s1']).toBeDefined()
  void a
})

test('5a. a failed save is retried when the next snapshot is identical', async () => {
  const file = join(dir(), 'seen.json')
  let failing = true
  const a = mount(file, { failSaves: () => failing })
  await waitFor(() => a.frame().includes('alpha work'))
  await waitFor(() => a.counters.failed >= 1)
  expect(existsSync(file)).toBe(false)
  failing = false // the disk recovers; the snapshot has not changed since
  await sleep(IDLE_MS)
  expect(existsSync(file)).toBe(true)
  expect(a.counters.saves).toBeGreaterThanOrEqual(1)
})

test('5b. a failed save is retried when the failure is real (the file path is a directory)', async () => {
  const d = dir()
  const file = join(d, 'seen.json')
  // A directory squatting on the file's name makes the real rename fail with EISDIR/ENOTEMPTY.
  const { mkdirSync } = await import('node:fs')
  mkdirSync(join(file, 'sub'), { recursive: true })
  const a = mount(file, { seen: {} }) // loadSeen itself would throw on a directory, so hand the mount an empty read
  await waitFor(() => a.frame().includes("couldn't save seen state"))
  rmSync(file, { recursive: true }) // the obstruction goes away; snapshot unchanged
  await sleep(IDLE_MS)
  expect(existsSync(file) && readFileSync(file, 'utf8').includes('/x/alpha:s1')).toBe(true)
})

test('6. a change in the live-project list alone (snapshot unchanged) still writes, so the prune it enables is not skipped', async () => {
  const file = join(dir(), 'seen.json')
  // beta is on disk from an earlier run with a session that no longer exists.
  writeFileSync(file, JSON.stringify({ '/x/beta:gone': { updated: 1, hasRun: true } }))
  let betaVisible = false
  const a = mount(file, {
    projects: () => (betaVisible ? [ALPHA, BETA] : [ALPHA]),
    sessions: (d) => (d === '/x/alpha' ? [{ id: 's1', title: 'alpha work', time: { updated: 5_000 } }] : []), // beta lists empty
  })
  await waitFor(() => existsSync(file) && read(file)['/x/alpha:s1'] !== undefined)
  expect(read(file)['/x/beta:gone']).toBeDefined() // beta not live yet, so its watermark is kept
  betaVisible = true // beta becomes live: listed, empty. The snapshot does not change; the live-key list does
  await sleep(IDLE_MS)
  expect(read(file)['/x/beta:gone']).toBeUndefined() // pruned now that beta listed fresh and the key is gone
})

test('7a. unmounting with a flush pending writes it (the exit flush is not suppressed by the skip)', async () => {
  const file = join(dir(), 'seen.json')
  const a = mount(file)
  await waitFor(() => a.frame().includes('alpha work'))
  a.unmount() // inside the 1s coalescing window, before the timer fired
  expect(existsSync(file)).toBe(true)
  expect(read(file)['/x/alpha:s1']).toBeDefined()
})

test('7b. a remounted App (cli.ts re-reads seen and builds a new App after an attach) rewrites a file deleted while it was away', async () => {
  const file = join(dir(), 'seen.json')
  const first = mount(file)
  await waitFor(() => existsSync(file))
  first.unmount()
  rmSync(file)
  const second = mount(file) // fresh closure: `written` starts empty
  await waitFor(() => existsSync(file))
  expect(read(file)['/x/alpha:s1']).toBeDefined()
  void second
})

test('7c. a remounted App merges onto the file as it is at remount, so another instance\'s entries written while it was away survive', async () => {
  const file = join(dir(), 'seen.json')
  const first = mount(file)
  await waitFor(() => existsSync(file))
  first.unmount()
  writeFileSync(file, JSON.stringify({ ...read(file), '/x/beta:b1': { updated: 7, hasRun: true } })) // another instance wrote while we were attached
  const second = mount(file)
  await sleep(IDLE_MS)
  const final = read(file)
  expect(final['/x/beta:b1']).toBeDefined()
  expect(final['/x/alpha:s1']).toBeDefined()
  void second
})

test('8. (control) a snapshot change after the file was deleted does rewrite it, so the skip only holds back an unchanged snapshot', async () => {
  const file = join(dir(), 'seen.json')
  let updated = 5_000
  const a = mount(file, { sessions: (d) => (d === '/x/alpha' ? [{ id: 's1', title: 'alpha work', time: { updated } }] : []) })
  await waitFor(() => existsSync(file))
  rmSync(file)
  updated = 6_000 // the session moved: the snapshot differs from what was written
  await waitFor(() => existsSync(file), 5_000)
  expect(read(file)['/x/alpha:s1'].updated).toBe(6_000)
  void a
})
