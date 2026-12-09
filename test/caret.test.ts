import React, { useState } from 'react'
import { test, expect, vi, afterEach } from 'vitest'
import { Box, Text } from 'ink'
import { render as inkRender } from 'ink-testing-library'
import { CaretHost, CaretAnchor, useCaretAnchor, type CaretPos } from '../src/ui/caret.ts'
import { tick, waitFor } from './helpers.ts'

// The native terminal cursor is placed where a zero-width anchor lands in Ink's layout, so these
// tests build small layouts and check that the reported cell is the one the anchor occupies — the
// position comes from the layout engine, never from counting rows, so it follows any UI change.

const live: { unmount: () => void }[] = []
afterEach(() => {
  for (const i of live.splice(0)) i.unmount()
})
const render = (el: React.ReactElement) => {
  const i = inkRender(el)
  live.push(i)
  return i
}

// An input-shaped fixture: optional rows above, a bordered box, a prefix, text either side of the
// anchor. `active` is the input's focus.
function Line({ before, after = '', active = true, prefix = '❯ ' }: { before: string; after?: string; active?: boolean; prefix?: string }) {
  const ref = useCaretAnchor(active)
  return React.createElement(
    Box,
    null,
    React.createElement(Text, null, prefix),
    React.createElement(Text, null, before),
    React.createElement(CaretAnchor, { anchorRef: ref }),
    React.createElement(Text, null, after),
  )
}

const hosted = (onCaret: (p: CaretPos | undefined) => void, ...children: React.ReactNode[]) =>
  React.createElement(CaretHost, { onCaret }, React.createElement(Box, { flexDirection: 'column' }, ...children))

const last = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.at(-1)?.[0]

test('the reported cell is where the anchor sits: after the prefix and the text before it', async () => {
  const onCaret = vi.fn()
  render(hosted(onCaret, React.createElement(Line, { before: 'abc', after: 'def' })))
  await waitFor(() => last(onCaret))
  expect(last(onCaret)).toEqual({ x: 2 + 3, y: 0 })
})

test('rows above, a border and padding all move the cell, because layout does the counting', async () => {
  const onCaret = vi.fn()
  render(
    hosted(
      onCaret,
      React.createElement(Text, null, 'header one'),
      React.createElement(Text, null, 'header two'),
      React.createElement(
        Box,
        { borderStyle: 'round', paddingLeft: 1, flexDirection: 'column' },
        React.createElement(Text, null, 'first line of the box'),
        React.createElement(Line, { before: 'fix' }),
      ),
    ),
  )
  await waitFor(() => last(onCaret))
  // 2 header rows + the top border + the box's first line; border column + padding + '❯ ' + 'fix'.
  expect(last(onCaret)).toEqual({ x: 1 + 1 + 2 + 3, y: 2 + 1 + 1 })
})

test('a two-cell character before the caret counts as two columns', async () => {
  const onCaret = vi.fn()
  render(hosted(onCaret, React.createElement(Line, { before: '日本a', prefix: '' })))
  await waitFor(() => last(onCaret))
  expect(last(onCaret)).toEqual({ x: 2 + 2 + 1, y: 0 })
})

test('an empty line puts the caret right after the prefix', async () => {
  const onCaret = vi.fn()
  render(hosted(onCaret, React.createElement(Line, { before: '' })))
  await waitFor(() => last(onCaret))
  expect(last(onCaret)).toEqual({ x: 2, y: 0 })
})

test('when rows appear above the input, the caret follows them down', async () => {
  const onCaret = vi.fn()
  let addRow: () => void = () => {}
  function Screen() {
    const [rows, setRows] = useState(1)
    addRow = () => setRows((n) => n + 1)
    return React.createElement(
      Box,
      { flexDirection: 'column' },
      ...Array.from({ length: rows }, (_, i) => React.createElement(Text, { key: i }, `row ${i}`)),
      React.createElement(Line, { before: 'ab' }),
    )
  }
  render(React.createElement(CaretHost, { onCaret }, React.createElement(Screen)))
  await waitFor(() => last(onCaret)?.y === 1)
  addRow()
  await waitFor(() => last(onCaret)?.y === 2)
  expect(last(onCaret)).toEqual({ x: 4, y: 2 })
})

test('an inactive input reports nothing, so the cursor stays hidden', async () => {
  const onCaret = vi.fn()
  render(hosted(onCaret, React.createElement(Line, { before: 'abc', active: false })))
  await tick()
  await tick()
  expect(last(onCaret)).toBeUndefined()
})

test('focus moving between two inputs moves the caret, and an inactive one never clears the active one', async () => {
  const onCaret = vi.fn()
  let focus: (which: 'a' | 'b' | null) => void = () => {}
  function Screen() {
    const [which, setWhich] = useState<'a' | 'b' | null>('a')
    focus = setWhich
    return React.createElement(
      Box,
      { flexDirection: 'column' },
      React.createElement(Line, { before: 'first', active: which === 'a' }),
      // Rendered after the active one, so its "nothing to report" lands second in the commit.
      React.createElement(Line, { before: 'second input', active: which === 'b' }),
    )
  }
  render(React.createElement(CaretHost, { onCaret }, React.createElement(Screen)))
  await waitFor(() => last(onCaret))
  expect(last(onCaret)).toEqual({ x: 2 + 5, y: 0 })
  focus('b')
  await waitFor(() => last(onCaret)?.y === 1)
  expect(last(onCaret)).toEqual({ x: 2 + 12, y: 1 })
  focus(null)
  await waitFor(() => last(onCaret) === undefined)
})

test('unmounting the focused input releases the cursor', async () => {
  const onCaret = vi.fn()
  let hide: () => void = () => {}
  function Screen() {
    const [shown, setShown] = useState(true)
    hide = () => setShown(false)
    return shown ? React.createElement(Line, { before: 'abc' }) : React.createElement(Text, null, 'no input here')
  }
  render(React.createElement(CaretHost, { onCaret }, React.createElement(Screen)))
  await waitFor(() => last(onCaret))
  hide()
  await waitFor(() => last(onCaret) === undefined)
})

test('re-rendering without moving reports nothing new — no render loop', async () => {
  const onCaret = vi.fn()
  let bump: () => void = () => {}
  function Screen() {
    const [, setN] = useState(0)
    bump = () => setN((n) => n + 1)
    return React.createElement(Line, { before: 'abc' })
  }
  render(React.createElement(CaretHost, { onCaret }, React.createElement(Screen)))
  await waitFor(() => last(onCaret))
  const calls = onCaret.mock.calls.length
  bump()
  bump()
  await tick()
  expect(onCaret.mock.calls.length).toBe(calls)
})

test('without a host the anchor still renders and nothing throws (previews, screenshots, unit renders)', () => {
  const { lastFrame } = render(React.createElement(Line, { before: 'abc', after: 'def' }))
  expect(lastFrame()).toBe('❯ abcdef')
})

test('the anchor takes no space: the line reads exactly as the text', () => {
  const { lastFrame } = render(hosted(() => {}, React.createElement(Line, { before: 'fix the ', after: 'parser' })))
  expect(lastFrame()).toBe('❯ fix the parser')
})
