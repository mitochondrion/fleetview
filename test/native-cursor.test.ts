import React, { useState } from 'react'
import { test, expect, vi, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'
import { render } from 'ink'
import stringWidth from 'string-width'
import { waitFor } from './helpers.ts'
import { gatedStdout } from '../src/gated-stdout.ts'
import { CaretHost } from '../src/ui/caret.ts'
import { DispatchInput } from '../src/ui/dispatch-input.ts'
import { App } from '../src/app.ts'
import { graphemes } from '../src/text-utils.ts'

// End to end, through real Ink (not ink-testing-library's debug mode, which emits no cursor at all)
// and the same gated stdout cli.ts renders through: what a user sees is the screen a terminal draws
// from those bytes, so these tests replay them into a small terminal emulator and look at its
// screen and its cursor — where it is, what character it is on, whether it is showing.

// Just enough of a VT100 for what Ink and the gate write: text, CR/LF, cursor up/down/left/right
// and to-column, absolute positioning, erase line/screen, cursor show/hide, scrolling at the
// bottom. Everything else (SGR colours, OSC titles, private modes like kitty keys, mouse,
// synchronised updates) draws nothing and is skipped.
class Terminal extends EventEmitter {
  isTTY = true
  columns: number
  rows: number
  cells: string[][]
  row = 0
  col = 0
  visible = true
  constructor(columns = 80, rows = 24) {
    super()
    this.columns = columns
    this.rows = rows
    this.cells = Array.from({ length: rows }, () => this.blank())
  }
  private blank() {
    return Array.from({ length: this.columns }, () => ' ')
  }
  write = (chunk: unknown) => {
    this.feed(String(chunk))
    return true
  }
  private lineFeed() {
    if (this.row === this.rows - 1) {
      this.cells.shift()
      this.cells.push(this.blank())
    } else {
      this.row++
    }
  }
  feed(s: string) {
    let i = 0
    while (i < s.length) {
      const c = s[i]!
      if (c === '\x1b') {
        const csi = /^\x1b\[([?<>=]?)([0-9;]*)([ -/]*)([@-~])/.exec(s.slice(i))
        if (csi) {
          this.csi(csi[1]!, csi[2]!, csi[4]!)
          i += csi[0].length
          continue
        }
        const osc = /^\x1b\][^\x07\x1b]*(\x07|\x1b\\)/.exec(s.slice(i))
        i += osc ? osc[0].length : 2
        continue
      }
      if (c === '\n') {
        this.lineFeed()
        this.col = 0
        i++
        continue
      }
      if (c === '\r') {
        this.col = 0
        i++
        continue
      }
      if (c < ' ') {
        i++
        continue
      }
      // One grapheme: up to the next escape or control character.
      let j = i
      while (j < s.length && s[j]! >= ' ' && s[j] !== '\x1b') j++
      for (const g of graphemes(s.slice(i, j))) {
        const w = stringWidth(g)
        if (this.col < this.columns) {
          this.cells[this.row]![this.col] = g
          for (let k = 1; k < w && this.col + k < this.columns; k++) this.cells[this.row]![this.col + k] = ''
        }
        this.col = Math.min(this.columns - 1, this.col + w)
      }
      i = j
    }
  }
  private csi(prefix: string, params: string, final: string) {
    const n = (k: number, d = 1) => {
      const v = Number(params.split(';')[k])
      return Number.isFinite(v) && v > 0 ? v : d
    }
    if (prefix === '?') {
      if (params === '25' && final === 'h') this.visible = true
      if (params === '25' && final === 'l') this.visible = false
      return
    }
    if (prefix) return
    switch (final) {
      case 'A': this.row = Math.max(0, this.row - n(0)); break
      case 'B': this.row = Math.min(this.rows - 1, this.row + n(0)); break
      case 'C': this.col = Math.min(this.columns - 1, this.col + n(0)); break
      case 'D': this.col = Math.max(0, this.col - n(0)); break
      case 'G': this.col = Math.min(this.columns - 1, n(0) - 1); break
      case 'H': this.row = Math.min(this.rows - 1, n(0) - 1); this.col = Math.min(this.columns - 1, n(1) - 1); break
      case 'K': {
        const line = this.cells[this.row]!
        const mode = Number(params || 0)
        for (let k = 0; k < this.columns; k++) if (mode === 2 || (mode === 0 && k >= this.col) || (mode === 1 && k <= this.col)) line[k] = ' '
        break
      }
      case 'J': if (params === '2' || params === '3') this.cells = Array.from({ length: this.rows }, () => this.blank()); break
    }
  }
  // The screen as text, one string per row, trailing blanks trimmed.
  screen() {
    return this.cells.map((l) => l.join('').replace(/ +$/, ''))
  }
  // The row of the screen the cursor is on, with the cursor spelled as a █ inserted at its cell —
  // the same spelling test/helpers.ts markCaret uses.
  cursorLine() {
    const line = this.cells[this.row]!
    return (line.slice(0, this.col).join('') + '█' + line.slice(this.col).join('')).replace(/ +$/, '')
  }
}

class FakeStdin extends EventEmitter {
  isTTY = true
  data: string | null = null
  write = (data: string) => {
    this.data = data
    this.emit('readable')
    this.emit('data', data)
  }
  setEncoding = () => {}
  setRawMode = () => {}
  resume = () => {}
  pause = () => {}
  ref = () => {}
  unref = () => {}
  read = () => {
    const { data } = this
    this.data = null
    return data
  }
}

const live: { unmount: () => void }[] = []
afterEach(() => {
  for (const instance of live.splice(0)) instance.unmount()
  vi.restoreAllMocks()
})

// As cli.ts renders: through the gate (cursor hidden while fleetview owns the terminal), inside a
// CaretHost. `interactive: true` so CI renders live frames the way a terminal session does (see
// gated-stdout.test.ts).
function mount(element: React.ReactElement, term = new Terminal()) {
  const gate = gatedStdout(term as any, { cursor: true })
  const stdin = new FakeStdin()
  const instance = render(React.createElement(CaretHost, null, element), {
    stdout: gate as any,
    stdin: stdin as any,
    interactive: true,
    exitOnCtrlC: false,
    patchConsole: false,
  })
  live.push(instance)
  return { term, gate, stdin, instance }
}

test('the terminal shows its cursor on the prompt\'s caret cell', async () => {
  const { term } = mount(React.createElement(DispatchInput, { value: 'fix the parser', cursor: 8, view: 'main', columns: 40 }))
  await waitFor(() => term.screen().some((l) => l.includes('fix the parser')) && term.visible)
  expect(term.cursorLine()).toBe('│❯ fix the █parser                      │')
  expect(term.cells[term.row]![term.col]).toBe('p')
})

test('an empty prompt shows the cursor on the placeholder, and an unfocused one hides it', async () => {
  function Toggle({ focused }: { focused: boolean }) {
    return React.createElement(DispatchInput, { value: '', view: 'main', columns: 40, focused })
  }
  const { term, instance } = mount(React.createElement(Toggle, { focused: true }))
  await waitFor(() => term.visible && term.screen().some((l) => l.includes('describe a task')))
  expect(term.cursorLine()).toContain('│❯ █describe a task')
  instance.rerender(React.createElement(CaretHost, null, React.createElement(Toggle, { focused: false })))
  await waitFor(() => !term.visible)
})

// The host re-renders only when the caret moves; everything else re-renders without it. Ink keeps the
// committed cursor across those frames, and a row added above moves the anchor, which re-reports.
test('the cursor survives frames the host does not render, and follows rows added above', async () => {
  let bump: () => void = () => {}
  function Screen() {
    const [rows, setRows] = useState(1)
    bump = () => setRows((r) => r + 1)
    return React.createElement(
      React.Fragment,
      null,
      ...Array.from({ length: rows }, (_, i) => React.createElement('ink-text', { key: i }, `status ${i}`)),
      React.createElement(DispatchInput, { value: 'go', view: 'main', columns: 30 }),
    )
  }
  const { term } = mount(React.createElement(Screen))
  await waitFor(() => term.visible && term.cursorLine().includes('❯ go█'))
  const before = term.row
  bump()
  await waitFor(() => term.screen().some((l) => l.includes('status 1')))
  await waitFor(() => term.visible && term.row === before + 1)
  expect(term.cursorLine()).toContain('❯ go█')
})

// The whole attach cycle, with the real App: while a session owns the terminal fleetview draws
// nothing and its cursor is the child's; back in the roster, the cursor returns to the caret.
test('attaching hands the cursor to the child, and returning puts it back on the caret', async () => {
  const server = { host: '127.0.0.1', port: 4900 }
  const project = { id: 'a-1', worktree: '/x/alpha', vcs: 'git', time: { created: 1, updated: 1000 } }
  const client = {
    listProjects: vi.fn(() => Promise.resolve([project])),
    listSessions: vi.fn(() => Promise.resolve([{ id: 's1', title: 'fix tests', time: { updated: Date.now() } }])),
    listMessages: vi.fn(() => Promise.resolve([])),
    sessionStatus: vi.fn(() => Promise.resolve({})),
    listPermissions: vi.fn(() => Promise.resolve([])),
    listQuestions: vi.fn(() => Promise.resolve([])),
  }
  let back: (outcome: unknown) => void = () => {}
  let ctx!: ReturnType<typeof mount>
  const onAction = vi.fn((action: any) => {
    if (action.type !== 'enter') return
    // What cli.ts's attachLoop does: close the gate, hand the terminal over, and on return reclaim it
    // (open with the reset prelude, clear Ink's frame, clear the screen) before App hears back.
    ctx.gate.close()
    return new Promise((resolve) => {
      back = (outcome) => {
        ctx.gate.open('')
        ctx.instance.clear()
        ctx.gate.write('\x1b[2J\x1b[3J\x1b[H')
        resolve(outcome)
      }
    })
  })
  ctx = mount(
    React.createElement(App as any, {
      server,
      client,
      connectEventsImpl: vi.fn(() => ({ done: Promise.resolve(), stop: vi.fn() })),
      ensureServerImpl: vi.fn(() => Promise.resolve({ ok: true, server })),
      serverReady: true,
      roster: { groupBy: 'state', sessions: [{ worktree: '/x/alpha', id: 's1', addedAt: 1 }] },
      persistRoster: vi.fn(),
      onAction,
    }),
  )
  const { term, stdin } = ctx
  await waitFor(() => term.screen().some((l) => l.includes('fix tests')) && term.visible)
  expect(term.cursorLine()).toContain('❯ █describe a task')

  stdin.write('\r') // Enter on an empty prompt attaches the selected row
  await waitFor(() => onAction.mock.calls.some(([a]) => a.type === 'enter'))
  // The gate's close shows the cursor for the child; fleetview writes nothing more.
  expect(term.visible).toBe(true)
  term.feed('\x1b[2J\x1b[Hchild session $ ')
  await new Promise((r) => setTimeout(r, 50))
  expect(term.screen()[0]).toBe('child session $')
  expect(term.cursorLine()).toBe('child session $ █')

  back({ detached: true, sessionId: 's1', worktree: '/x/alpha' })
  await waitFor(() => term.screen().some((l) => l.includes('fix tests')) && term.visible && term.cursorLine().includes('❯ █describe a task'))
  expect(term.screen().join('\n')).not.toContain('child session')

  // And it still tracks typing after the round trip.
  stdin.write('hi')
  await waitFor(() => term.cursorLine().includes('❯ hi█'))
  expect(term.visible).toBe(true)
})
