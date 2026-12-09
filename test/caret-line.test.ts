import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { render } from 'ink-testing-library'
import { Box, Text } from 'ink'
import stringWidth from 'string-width'
import { CaretHost, CaretLine, caretWindow, type CaretPos } from '../src/ui/caret.ts'
import { graphemes } from '../src/text-utils.ts'

const h = React.createElement
const plain = (s: string | undefined) => (s ?? '').replace(/\x1b\[[0-9;]*m/g, '')
const tick = () => new Promise((r) => setTimeout(r, 0))

// The cells the caret stands on: the grapheme under it, or the empty cell after the end.
const caretCells = (line: string, col: number) => Math.max(1, stringWidth(graphemes(line.slice(col))[0] ?? ' '))

describe('caretWindow — which part of a line is on screen', () => {
  it('shows a line that fits whole, split at the caret', () => {
    expect(caretWindow('fix it', 6, 20)).toEqual({ before: 'fix it', after: '' })
    expect(caretWindow('fix it', 2, 20)).toEqual({ before: 'fi', after: 'x it' })
    expect(caretWindow('fix it', 0, 20)).toEqual({ before: '', after: 'fix it' })
  })

  it('an empty line is empty on both sides', () => {
    expect(caretWindow('', 0, 10)).toEqual({ before: '', after: '' })
  })

  it('keeps the head while the caret is inside it, cutting the tail', () => {
    expect(caretWindow('abcdefghij', 0, 4)).toEqual({ before: '', after: 'abcd' })
    expect(caretWindow('abcdefghij', 2, 4)).toEqual({ before: 'ab', after: 'cd' })
    // The caret on the last visible cell still counts as inside.
    expect(caretWindow('abcdefghij', 3, 4)).toEqual({ before: 'abc', after: 'd' })
  })

  it('scrolls once the caret passes the head, so the caret sits on the last cell', () => {
    expect(caretWindow('abcdefghij', 4, 4)).toEqual({ before: 'bcd', after: 'e' })
    expect(caretWindow('abcdefghij', 7, 4)).toEqual({ before: 'efg', after: 'h' })
  })

  it('at the end of a long line shows the tail plus the empty cell the caret stands on', () => {
    expect(caretWindow('abcdefghij', 10, 4)).toEqual({ before: 'hij', after: '' })
  })

  it('counts two-cell characters as two cells', () => {
    // 6 characters, 12 cells; with the caret on the empty end cell only 5 cells are left: two of them.
    expect(caretWindow('日本語日本語', 6, 6)).toEqual({ before: '本語', after: '' })
    expect(caretWindow('日本語', 0, 4)).toEqual({ before: '', after: '日本' })
    // A two-cell character never shows half: 3 cells hold one, not one and a half.
    expect(caretWindow('日本語', 0, 3)).toEqual({ before: '', after: '日' })
  })

  it('makes room for a two-cell character under the caret', () => {
    // 'abcd' (4) + '日' under the caret (2) is 6 > 5: one cell of the head goes.
    expect(caretWindow('abcd日', 4, 5)).toEqual({ before: 'bcd', after: '日' })
    expect(caretWindow('abcd日', 4, 6)).toEqual({ before: 'abcd', after: '日' })
  })

  it('never splits a grapheme cluster', () => {
    const family = '👨‍👩‍👧'
    const accent = 'é'
    expect(caretWindow(`ab${family}cd`, 2, 20)).toEqual({ before: 'ab', after: `${family}cd` })
    expect(caretWindow(`${accent}${accent}${accent}`, 6, 3)).toEqual({ before: `${accent}${accent}`, after: '' })
    expect(caretWindow(`x${family}`, 1 + family.length, 3)).toEqual({ before: family, after: '' })
  })

  it('clamps a caret outside the line', () => {
    expect(caretWindow('abc', 99, 10)).toEqual({ before: 'abc', after: '' })
    expect(caretWindow('abc', -3, 10)).toEqual({ before: '', after: 'abc' })
  })

  it('shows nothing in no room, and nothing but the caret in one cell', () => {
    expect(caretWindow('abc', 1, 0)).toEqual({ before: '', after: '' })
    expect(caretWindow('abc', 3, 1)).toEqual({ before: '', after: '' })
    expect(caretWindow('abc', 1, 1)).toEqual({ before: '', after: 'b' })
    // The caret's two-cell character does not fit one cell: nothing is shown rather than half of it.
    expect(caretWindow('日', 0, 1)).toEqual({ before: '', after: '' })
  })

  it('stays cheap and exact on a huge pasted line, wherever the caret is', () => {
    const line = 'x'.repeat(500_000) + 'TAIL'
    // #185: pin the work, not a wall-clock budget a loaded runner can blow — the segmenter only
    // ever sees a bounded slice around the caret, never the whole paste.
    const segment = vi.spyOn(Intl.Segmenter.prototype, 'segment')
    try {
      expect(caretWindow(line, line.length, 8)).toEqual({ before: 'xxxTAIL', after: '' })
      expect(caretWindow(line, 0, 4)).toEqual({ before: '', after: 'xxxx' })
      expect(caretWindow(line, 250_000, 4)).toEqual({ before: 'xxx', after: 'x' })
      expect(segment).toHaveBeenCalled()
      for (const [text] of segment.mock.calls) expect(text.length).toBeLessThanOrEqual(8 * 16 + 16)
    } finally {
      segment.mockRestore()
    }
    // A huge line of clusters and wide characters keeps whole graphemes at the cut too.
    const wide = '👨‍👩‍👧日'.repeat(100_000)
    expect(caretWindow(wide, wide.length, 7).before).toBe('日👨‍👩‍👧日')
    expect(caretWindow(wide, 0, 5).after).toBe('👨‍👩‍👧日')
  })

  // The invariants every caller relies on, over random lines of narrow, wide, zero-width-joined and
  // combining characters: the window fits, the caret's cell is always on screen, the two halves are
  // exactly the text around the caret, the head is kept while it fits, and a scrolled window wastes
  // no cell before the caret.
  it('holds its invariants on random input', () => {
    const pool = ['a', 'b', ' ', '日', '本', '👨‍👩‍👧', 'é', '🇯🇵', 'z']
    let seed = 7
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) % n)
    for (let run = 0; run < 2000; run++) {
      const gs = Array.from({ length: rand(30) }, () => pool[rand(pool.length)]!)
      const line = gs.join('')
      const k = rand(gs.length + 1)
      const col = gs.slice(0, k).join('').length
      const width = rand(16)
      const { before, after } = caretWindow(line, col, width)
      const cell = caretCells(line, col)
      const ctx = JSON.stringify({ line, col, width, before, after })
      expect(line.slice(0, col).endsWith(before), ctx).toBe(true)
      expect(line.slice(col).startsWith(after), ctx).toBe(true)
      expect(stringWidth(before) + stringWidth(after), ctx).toBeLessThanOrEqual(width)
      if (width >= cell) {
        // The caret's cell is on screen: what is before it leaves room for it.
        expect(stringWidth(before) + cell, ctx).toBeLessThanOrEqual(width)
        if (k < gs.length) expect(after.startsWith(gs[k]!), ctx).toBe(true)
        if (stringWidth(line.slice(0, col)) + cell <= width) {
          expect(before, ctx).toBe(line.slice(0, col))
        } else {
          // Scrolled: one more grapheme before the caret would push the caret off.
          const next = gs[k - graphemes(before).length - 1]!
          expect(stringWidth(next + before) + cell, ctx).toBeGreaterThan(width)
        }
      } else {
        expect(before, ctx).toBe('')
      }
    }
  })
})

function hosted(onCaret: (p: CaretPos | undefined) => void, child: React.ReactElement) {
  return h(CaretHost, { onCaret }, h(Box, { flexDirection: 'column' }, child))
}

const row = (prefix: string, line: React.ReactElement) => h(Box, null, h(Text, null, prefix), line)

describe('CaretLine — one input line with the caret anchored in it', () => {
  it('puts the caret after the text before it', async () => {
    const seen: (CaretPos | undefined)[] = []
    const { lastFrame } = render(hosted((p) => seen.push(p), row('❯ ', h(CaretLine, { text: 'fix the parser', cursor: 8, width: 30, active: true }))))
    await tick()
    expect(lastFrame()).toBe('❯ fix the parser')
    expect(seen.at(-1)).toEqual({ x: 10, y: 0 })
  })

  it('reads the same with or without the caret: the anchor takes no cell', async () => {
    const seen: (CaretPos | undefined)[] = []
    const line = (active: boolean) => row('> ', h(CaretLine, { text: 'abc def', cursor: 3, width: 30, active }))
    const on = render(hosted((p) => seen.push(p), line(true)))
    const off = render(hosted(() => {}, line(false)))
    await tick()
    expect(on.lastFrame()).toBe(off.lastFrame())
    expect(seen.at(-1)).toEqual({ x: 5, y: 0 })
  })

  it('an inactive line places no caret', async () => {
    const seen: (CaretPos | undefined)[] = []
    render(hosted((p) => seen.push(p), row('> ', h(CaretLine, { text: 'abc', cursor: 3, width: 30, active: false }))))
    await tick()
    expect(seen).toEqual([])
  })

  it('a long line scrolls inside its width and never wraps, the caret on its last cell', async () => {
    const seen: (CaretPos | undefined)[] = []
    const text = 'the quick brown fox jumps over the lazy dog'
    const { lastFrame } = render(hosted((p) => seen.push(p), row('❯ ', h(CaretLine, { text, cursor: text.length, width: 10, active: true }))))
    await tick()
    // 9 cells of text, then the empty cell the caret stands on.
    expect(lastFrame()).toBe('❯  lazy dog')
    expect(seen.at(-1)).toEqual({ x: 2 + 9, y: 0 })
  })

  it('counts two-cell characters before the caret', async () => {
    const seen: (CaretPos | undefined)[] = []
    const { lastFrame } = render(hosted((p) => seen.push(p), row('❯ ', h(CaretLine, { text: '日本語のテスト', cursor: 3, width: 30, active: true }))))
    await tick()
    expect(lastFrame()).toBe('❯ 日本語のテスト')
    expect(seen.at(-1)).toEqual({ x: 2 + 6, y: 0 })
  })

  it('moves with the cursor', async () => {
    const seen: (CaretPos | undefined)[] = []
    const line = (cursor: number) => hosted((p) => seen.push(p), row('❯ ', h(CaretLine, { text: 'hello', cursor, width: 30, active: true })))
    const { rerender } = render(line(5))
    await tick()
    rerender(line(0))
    await tick()
    rerender(line(2))
    await tick()
    expect(seen).toEqual([{ x: 7, y: 0 }, { x: 2, y: 0 }, { x: 4, y: 0 }])
  })

  it('an empty line shows its placeholder with the caret on its first cell', async () => {
    const seen: (CaretPos | undefined)[] = []
    const { lastFrame } = render(hosted((p) => seen.push(p), row('❯ ', h(CaretLine, { text: '', cursor: 0, width: 40, active: true, placeholder: 'describe a task' }))))
    await tick()
    expect(plain(lastFrame())).toBe('❯ describe a task')
    expect(seen.at(-1)).toEqual({ x: 2, y: 0 })
  })

  it('cuts a placeholder that does not fit rather than wrapping it', async () => {
    const { lastFrame } = render(hosted(() => {}, row('❯ ', h(CaretLine, { text: '', cursor: 0, width: 8, active: true, placeholder: 'describe a task' }))))
    await tick()
    expect(plain(lastFrame())).toBe('❯ describe')
  })

  it('dims the placeholder, not typed text', async () => {
    const placeholder = render(h(CaretLine, { text: '', cursor: 0, width: 20, active: false, placeholder: 'hint' }))
    const typed = render(h(CaretLine, { text: 'hint', cursor: 4, width: 20, active: false, placeholder: 'x' }))
    expect(placeholder.lastFrame()).toContain('\x1b[2mhint')
    expect(typed.lastFrame()).not.toContain('\x1b[2m')
  })

  it('sits right of whatever precedes it in the row, inside borders and padding', async () => {
    const seen: (CaretPos | undefined)[] = []
    render(
      hosted(
        (p) => seen.push(p),
        h(
          Box,
          { flexDirection: 'column' },
          h(Text, null, 'header'),
          h(Box, { borderStyle: 'round', paddingLeft: 2 }, row('Rename: ', h(CaretLine, { text: 'abc', cursor: 1, width: 20, active: true })), h(Text, null, ' (⏎ save)')),
        ),
      ),
    )
    await tick()
    expect(seen.at(-1)).toEqual({ x: 1 + 2 + 8 + 1, y: 1 + 1 })
  })
})
