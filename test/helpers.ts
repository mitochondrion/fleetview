import { vi } from 'vitest'
import React from 'react'
import stringWidth from 'string-width'
import { CaretHost, type CaretPos } from '../src/ui/caret.ts'
import { graphemes } from '../src/text-utils.ts'
// Shared test timing helpers. One copy, so a ceiling tuned for loaded CI runners can't drift
// between files again.

// A fixed sleep. Only for giving a NEGATIVE assertion its window, or for spacing two stdin writes
// so they read as separate keypresses. A positive assertion waits on its condition (waitFor).
export const tick = () => new Promise((r) => setTimeout(r, 20))

// 15s default, not 3s: the ceiling only bounds failure-detection latency, the condition is polled
// and a passing wait returns as soon as it holds. 3s was repeatedly not enough on a loaded macOS CI
// runner with 40+ test files competing for the event loop. vitest.config.js sets testTimeout above
// this ceiling so a slow wait fails as a waitFor timeout, not as the test being killed mid-render.
export const WAIT_MS = 15000
export const waitFor = async (fn: () => unknown, timeoutMs = WAIT_MS, stepMs = 10) => {
  const start = Date.now()
  for (;;) {
    if (fn()) return
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out')
    await new Promise((r) => setTimeout(r, stepMs))
  }
}

// waitFor for a callback that asserts (expect) rather than returns a boolean, so a timeout still
// reports the failed expectation. Same 15s ceiling: vi.waitFor's own default is 1s.
export const waitForExpect = <T>(fn: () => T) => vi.waitFor(fn, { timeout: WAIT_MS, interval: 10 })

// A block caret (ui/caret.ts) is the character under it in inverse video, which a plain-text match
// can't see. This spells it as `[x]` so a test can assert where the caret is, then strips the rest
// of the SGR codes so the match stays contiguous. Takes the RAW frame — once stripped, the caret
// is gone.
export const showCaret = (frame: string | undefined) =>
  (frame ?? '').replace(/\x1b\[7m([\s\S]*?)\x1b\[27m/g, '[$1]').replace(/\x1b\[[0-9;]*m/g, '')

// The native caret (ui/caret.ts) is the terminal's own cursor, which no frame contains: Ink puts it
// there with escape codes after the frame, and ink-testing-library renders in debug mode, which
// emits none. markCaret spells it in a plain frame by inserting █ at its cell, so a test reads the
// caret as standing before the character it is on — `fix the █parser` — and, at the end of a line,
// right after the text — `fix the parser█`. A line shorter than the cursor's column is padded out
// to it.
export const CARET_MARK = '█'
export function markCaret(frame: string, pos: CaretPos | undefined): string {
  if (!pos) return frame
  const lines = frame.split('\n')
  while (lines.length <= pos.y) lines.push('')
  let cells = 0
  let out = ''
  let placed = false
  for (const g of graphemes(lines[pos.y]!)) {
    if (!placed && cells >= pos.x) {
      out += CARET_MARK
      placed = true
    }
    out += g
    cells += stringWidth(g)
  }
  if (!placed) out += ' '.repeat(Math.max(0, pos.x - cells)) + CARET_MARK
  lines[pos.y] = out
  return lines.join('\n')
}

const stripSgr = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '')

// Renders `element` inside a CaretHost, as cli.ts does, and reads frames with the caret marked:
// lastFrame() is the frame without colour codes and with markCaret's █ where the cursor is;
// rawFrame() keeps the codes and has no mark; caret() is the cursor's cell, or undefined while no
// input holds it. Pass the render function (ink-testing-library's, or a file's wrapper of it).
export function renderWithCaret(renderFn: (el: React.ReactElement, ...rest: any[]) => any, element: React.ReactElement, ...rest: any[]) {
  let pos: CaretPos | undefined
  const host = (el: React.ReactElement) => React.createElement(CaretHost, { onCaret: (p: CaretPos | undefined) => { pos = p } }, el)
  const instance = renderFn(host(element), ...rest)
  return {
    ...instance,
    lastFrame: (): string => markCaret(stripSgr(instance.lastFrame() ?? ''), pos),
    rawFrame: (): string => instance.lastFrame() ?? '',
    caret: () => pos,
    rerender: (el: React.ReactElement) => instance.rerender(host(el)),
  } as {
    stdin: { write: (s: string) => void }
    lastFrame: () => string
    rawFrame: () => string
    caret: () => CaretPos | undefined
    rerender: (el: React.ReactElement) => void
    unmount: () => void
    frames: string[]
  }
}
