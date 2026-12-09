import { test, expect } from 'vitest'
import React from 'react'
import { Box, Text } from 'ink'
import { render } from 'ink-testing-library'
import { markCaret, renderWithCaret } from './helpers.ts'
import { CaretLine } from '../src/ui/caret.ts'

const h = React.createElement

// markCaret spells the native cursor in a plain frame: it inserts █ at the cursor's cell, so the
// caret reads as standing before the character it is on, and at the end of a line it follows the
// text — `fix the █parser`, `fix the parser█`.
test('markCaret inserts the mark at a cell of a line', () => {
  expect(markCaret('ab\ncdef', { x: 2, y: 1 })).toBe('ab\ncd█ef')
  expect(markCaret('ab\ncdef', { x: 0, y: 0 })).toBe('█ab\ncdef')
})

test('markCaret pads a short line out to the cursor', () => {
  expect(markCaret('ab', { x: 2, y: 0 })).toBe('ab█')
  expect(markCaret('ab', { x: 4, y: 0 })).toBe('ab  █')
  expect(markCaret('ab', { x: 0, y: 2 })).toBe('ab\n\n█')
})

test('markCaret counts cells, not code units', () => {
  expect(markCaret('日本語', { x: 4, y: 0 })).toBe('日本█語')
  expect(markCaret('👨‍👩‍👧x', { x: 2, y: 0 })).toBe('👨‍👩‍👧█x')
})

test('markCaret leaves a frame without a cursor alone', () => {
  expect(markCaret('abc', undefined)).toBe('abc')
})

test('renderWithCaret shows where an anchored caret is, across rerenders', () => {
  const line = (cursor: number, active = true) => h(Box, null, h(Text, null, '❯ '), h(CaretLine, { text: 'hello', cursor, width: 20, active }))
  const r = renderWithCaret(render, line(5))
  expect(r.lastFrame()).toBe('❯ hello█')
  r.rerender(line(1))
  expect(r.lastFrame()).toBe('❯ h█ello')
  r.rerender(line(1, false))
  expect(r.lastFrame()).toBe('❯ hello')
  expect(r.caret()).toBeUndefined()
  r.unmount()
})

test('renderWithCaret strips colour from the frame and keeps it in rawFrame', () => {
  const r = renderWithCaret(render, h(Text, { color: 'red' }, 'red'))
  expect(r.lastFrame()).toBe('red')
  expect(r.rawFrame()).toContain('\x1b[')
  r.unmount()
})
