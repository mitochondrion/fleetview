import React from 'react'
import { test, expect, vi } from 'vitest'
import { render } from 'ink-testing-library'
import { renderWithCaret } from './helpers.ts'
import { StatusBadge, badgeGlyph, stateLabel } from '../src/ui/status-badge.ts'
import { DispatchInput, hints } from '../src/ui/dispatch-input.ts'
import { summarise } from '../src/ui/header.ts'

// Shape carries state now: `✳` asks for you, `✻/✽` is working, `•` is settled. Liveness still
// wins — a dead project's sessions all show `∙` whatever their state.
test('StatusBadge shape tracks state, and liveness overrides it', () => {
  expect(render(React.createElement(StatusBadge, { status: 'waiting', alive: true })).lastFrame()).toContain('✳')
  expect(render(React.createElement(StatusBadge, { status: 'running', alive: true })).lastFrame()).toContain('✻')
  for (const status of ['done', 'idle', 'error', 'stopped']) {
    expect(render(React.createElement(StatusBadge, { status, alive: true })).lastFrame()).toContain('•')
  }
  for (const status of ['running', 'waiting', 'done', 'idle', 'error', 'stopped']) {
    expect(render(React.createElement(StatusBadge, { status, alive: false })).lastFrame()).toContain('∙')
  }
})

test('a working session animates between frames; every other state holds still', () => {
  expect(badgeGlyph('running', { frame: 0 })).toBe('✻')
  expect(badgeGlyph('running', { frame: 1 })).toBe('✽')
  expect(badgeGlyph('done', { frame: 1 })).toBe('•')
})

test('a dead process shows the exited shape whatever the state says', () => {
  expect(badgeGlyph('running', { alive: false, frame: 1 })).toBe('∙')
})

test('state labels use agent view vocabulary', () => {
  expect(stateLabel('running')).toBe('working')
  expect(stateLabel('waiting')).toBe('needs input')
  expect(stateLabel('done')).toBe('completed')
  expect(stateLabel('error')).toBe('failed')
  expect(stateLabel('stopped')).toBe('stopped')
})

// Enter and space act on the input when it holds text and on the selected row when it doesn't, so
// the footer has to say which — it's the only signal the user gets for that switch.
test('hints swap the Enter verb on whether the input holds text', () => {
  expect(hints({ empty: true, view: 'main' } as any)).toContain('⏎ attach')
  expect(hints({ empty: true, view: 'main' } as any)).toContain('space peek')
  expect(hints({ empty: false, view: 'main' } as any)).toContain('⏎ dispatch')
  expect(hints({ empty: false, view: 'main' } as any)).not.toContain('⏎ attach')
})

test('hints offer roster membership only in browse', () => {
  expect(hints({ empty: true, view: 'browse' } as any)).toContain('^a add/remove')
  expect(hints({ empty: true, view: 'main' } as any)).toContain('^b browse')
})

// Audit 2026-11-07 H1: ⌥⏎ only attaches on opencode, so it is not offered for a process backend.
test('the footer drops ⌥⏎ +attach when the dispatch would go to a process backend', () => {
  expect(hints({ empty: false, view: 'main' })).toContain('⌥⏎ +attach')
  expect(hints({ empty: false, view: 'main', attachable: false })).not.toContain('⌥⏎')
})

// App reserves exactly one row for this line. At 109 graphemes it wrapped to two, so the frame
// came out a row taller than the terminal and scrolled the roster's top away.
test('the footer fits on one row of a standard terminal in every state', () => {
  for (const empty of [true, false]) {
    for (const view of ['main', 'browse']) {
      for (const kind of [undefined, 'shell', 'filter']) {
        const text = hints({ empty, view, kind } as any)
        expect([...text].length, `${empty}/${view}/${kind}: ${text}`).toBeLessThanOrEqual(80)
      }
    }
  }
})

const dispatch = (props: Record<string, unknown>) => renderWithCaret(render, React.createElement(DispatchInput, { view: 'main', value: '', ...props } as any))
// The prompt row, inside the border: `│❯ ` is 3 cells, and it sits below the border's top row.
const PROMPT_X = 3

test('DispatchInput shows a placeholder when empty and the typed text otherwise', () => {
  expect(dispatch({ value: '' }).lastFrame()).toContain('describe a task')
  const typed = dispatch({ value: 'fix the parser' }).lastFrame()
  expect(typed).toContain('fix the parser█')
  expect(typed).not.toContain('describe a task')
})

// The caret is the terminal's own cursor, so an empty prompt shows the placeholder exactly as
// written, the cursor on its first letter — no glyph pushed in front of it.
test('DispatchInput: an empty prompt puts the caret on the placeholder\'s first cell', () => {
  const r = dispatch({ value: '' })
  expect(r.caret()).toEqual({ x: PROMPT_X, y: 1 })
  expect(r.lastFrame()).toContain('❯ █describe a task and press ⏎')
  expect(r.rawFrame()).not.toContain('█')
})

test('DispatchInput: an unfocused prompt holds no caret and reads the same', () => {
  for (const value of ['', 'fix the parser']) {
    const on = dispatch({ value })
    const off = dispatch({ value, focused: false })
    expect(off.caret()).toBeUndefined()
    expect(off.rawFrame()).toBe(on.rawFrame())
  }
})

test('DispatchInput draws a bordered box with the ❯ prompt, hints below it', () => {
  const frame = render(React.createElement(DispatchInput, { value: '', view: 'main', columns: 80 })).lastFrame()
  expect(frame).toContain('╭') // rounded border, an obvious box
  expect(frame).toContain('❯')
  const lines = frame!.split('\n')
  expect(lines[lines.length - 1]).toContain('? help') // hints are the last row, outside the box
  // Border top/bottom + 1 prompt row + 1 hint row: matches INPUT_BOX_ROWS the app reserves.
  expect(lines.length).toBe(4)
})

test('DispatchInput surfaces a transient notice above the input', () => {
  const frame = render(
    React.createElement(DispatchInput, { value: '', view: 'main', notice: '^x again to delete' }),
  ).lastFrame()
  expect(frame).toContain('^x again to delete')
})

test('summarise always shows the three-way count, zeros included', () => {
  expect(
    summarise([{ status: 'waiting', pendingRequest: true }, { status: 'running' }, { status: 'done' }]),
  ).toBe('1 awaiting input · 1 working · 1 completed')
  // The header and the tab title must agree: a row that only looks like a question counts in
  // neither, or the two numbers on screen contradict each other.
  expect(summarise([{ status: 'waiting', pendingRequest: false }, { status: 'running' }])).toBe(
    '0 awaiting input · 1 working · 0 completed',
  )
  // Completed collects the same statuses as the roster's completed group: done, error, stopped,
  // idle — with failures called out separately since they're the ones worth a look.
  expect(summarise([{ status: 'done' }, { status: 'stopped' }, { status: 'idle' }])).toBe(
    '0 awaiting input · 0 working · 3 completed',
  )
  expect(summarise([{ status: 'error' }])).toBe('0 awaiting input · 0 working · 1 completed · 1 failed')
  expect(summarise([])).toBe('0 awaiting input · 0 working · 0 completed')
})

test('the footer says what Enter will do with a shell job or a filter', () => {
  expect(hints({ empty: false, view: 'main', kind: 'shell' })).toContain('⏎ run shell job')
  expect(hints({ empty: false, view: 'main', kind: 'filter' })).toBe('filtering · esc clears')
})

test('summarise ignores pull requests — the counts line is status only', () => {
  const open = { number: 5, state: 'OPEN', isDraft: false, url: 'https://github.com/o/r/pull/5' }
  // Open PRs surface in peek, not the counts line (the ready-for-review group and its count both
  // went, same call).
  expect(summarise([{ status: 'idle', prs: [open] }])).toBe('0 awaiting input · 0 working · 1 completed')
})

// The caret is the terminal's cursor over a cell, so moving it moves no text: every caret position
// renders the same frame.
test('DispatchInput: moving the caret mid-line leaves the text where it is', () => {
  const frames = [0, 4, 8, 13, 14].map((cursor) => dispatch({ value: 'fix the parser', cursor }).rawFrame())
  expect(new Set(frames).size).toBe(1)
  expect(frames[0]).toContain('fix the parser')
})

// #134: the caret is where the cursor is, and the line scrolls to keep it on screen.
test('DispatchInput puts the caret at `cursor` and keeps it visible on a long line', () => {
  const mid = dispatch({ value: 'fix the parser', cursor: 8 })
  expect(mid.lastFrame()).toContain('fix the █parser')
  expect(mid.caret()).toEqual({ x: PROMPT_X + 8, y: 1 })
  // cursor omitted: the caret sits at the end, as every preview and screenshot expects
  expect(dispatch({ value: 'fix the parser' }).lastFrame()).toContain('fix the parser█')
  // A line wider than the box with the caret near its start shows the head, not the tail.
  const long = 'a'.repeat(200) + ' tail'
  const head = dispatch({ value: long, cursor: 3, columns: 40 })
  expect(head.caret()).toEqual({ x: PROMPT_X + 3, y: 1 })
  expect(head.lastFrame()).not.toContain('tail')
  // Past the head the line scrolls and the caret rides the last cell before the border.
  const end = dispatch({ value: long, columns: 40 })
  expect(end.lastFrame()).toContain(' tail█ │') // the caret's empty cell, then the border
  expect(end.caret()).toEqual({ x: 40 - 2, y: 1 })
  // With the caret at the end of a multi-line prompt's first line, that line is the one with it.
  const two = dispatch({ value: 'one\ntwo', cursor: 3 })
  expect(two.lastFrame()).toContain('one█')
  expect(two.lastFrame()).toContain('two')
  expect(two.lastFrame()).not.toContain('two█')
})

test('DispatchInput: the caret is on the row of its line', () => {
  const value = 'one\ntwo\nthree'
  expect(dispatch({ value, cursor: 0 }).caret()).toEqual({ x: PROMPT_X, y: 1 })
  expect(dispatch({ value, cursor: 5 }).caret()).toEqual({ x: PROMPT_X + 1, y: 2 })
  expect(dispatch({ value, cursor: value.length }).caret()).toEqual({ x: PROMPT_X + 5, y: 3 })
  // At the very start of a line, after its newline.
  expect(dispatch({ value, cursor: 4 }).caret()).toEqual({ x: PROMPT_X, y: 2 })
  // An empty line between two others.
  expect(dispatch({ value: 'a\n\nb', cursor: 2 }).caret()).toEqual({ x: PROMPT_X, y: 2 })
})

// MAX_INPUT_ROWS (5) lines show at once; the window follows the caret and the caret row follows it.
test('DispatchInput: a prompt taller than the box scrolls and the caret stays on its row', () => {
  const lines = Array.from({ length: 8 }, (_, i) => `line${i}`)
  const value = lines.join('\n')
  const at = (n: number) => lines.slice(0, n).join('\n').length + (n ? 1 : 0)
  // Caret at the end: the last five lines, the caret on the last row.
  const end = dispatch({ value })
  expect(end.lastFrame()).toContain('line7█')
  expect(end.lastFrame()).not.toContain('line2')
  expect(end.caret()).toEqual({ x: PROMPT_X + 5, y: 5 })
  // Caret on the first line: the first five lines, the caret on the first row.
  const top = dispatch({ value, cursor: 0 })
  expect(top.lastFrame()).toContain('█line0')
  expect(top.lastFrame()).not.toContain('line5')
  expect(top.caret()).toEqual({ x: PROMPT_X, y: 1 })
  // Caret in the middle: its line at the top of the window.
  const mid = dispatch({ value, cursor: at(2) + 2 })
  expect(mid.caret()).toEqual({ x: PROMPT_X + 2, y: 1 })
  expect(mid.lastFrame()).toContain('li█ne2')
})

// Rows above the box — the notice, the suggestion list — push the caret down with them.
test('DispatchInput: the caret moves down with a notice and suggestions above the box', () => {
  expect(dispatch({ value: 'go', notice: '^x again to delete' }).caret()).toEqual({ x: PROMPT_X + 2, y: 2 })
  const suggestions = { sigil: '@', matches: [{ kind: 'agent', name: 'reviewer' }, { kind: 'agent', name: 'build' }] }
  const r = dispatch({ value: '@', notice: 'note', suggestions })
  expect(r.caret()).toEqual({ x: PROMPT_X + 1, y: 4 })
  expect(r.lastFrame()).toContain('❯ @█')
})

test('DispatchInput counts two-cell characters before the caret', () => {
  const r = dispatch({ value: '日本語 ok', cursor: 3 })
  expect(r.caret()).toEqual({ x: PROMPT_X + 6, y: 1 })
  expect(r.lastFrame()).toContain('日本語█ ok')
})

// A line that wrapped would move text the anchor cannot follow, so no width ever wraps one.
test('DispatchInput never wraps a line, at any width', () => {
  for (const columns of [8, 9, 12, 20, 33, 80]) {
    for (const value of ['', 'x'.repeat(100), '日'.repeat(60), 'a\n' + 'b'.repeat(90)]) {
      const r = dispatch({ value, columns })
      const rows = r.rawFrame().split('\n').length
      expect(rows, `${columns} ${JSON.stringify(value.slice(0, 5))}`).toBe(3 + Math.min(5, value.split('\n').length))
    }
  }
})
