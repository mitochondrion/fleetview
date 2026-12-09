import React, { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Box, Text, measureElement, useCursor, type DOMElement } from 'ink'
import stringWidth from 'string-width'
import type { CaretParts } from '../text-cursor.ts'
import { graphemes } from '../text-utils.ts'

// The children for a <Text> that shows a block cursor (see caretParts): the character under the
// caret in inverse video, so it keeps its place in the line, or the caret glyph past the end.
export const caretChildren = ({ before, at, after, onText }: CaretParts): React.ReactNode[] => [
  before,
  onText ? React.createElement(Text, { key: 'caret', inverse: true }, at) : at,
  after,
]

// ---------------------------------------------------------------------------------------------
// The native caret: the terminal's own cursor, placed on the focused input's caret cell — what
// agent view does. The terminal draws it, so it takes no cell, needs no colour, and blinks and takes
// the shape the user configured.
//
// Where it goes is never computed by counting rows. The focused input puts a zero-width
// <CaretAnchor> into its line, right at the caret, and after Ink lays the frame out
// useCaretAnchor reads where that anchor landed with Ink's measureElement(): the absolute cell in
// the live region, which is the same origin useCursor() positions from. Header rows, a notice, a
// suggestion list, a border, padding, a prompt prefix, two-cell characters — the layout engine has
// already accounted for all of them, and for whatever the UI grows next, so the cursor cannot drift
// from the text. The one requirement on an input is that its caret line never wraps (a wrapped
// line moves text without moving the anchor), which is why every input renders that line through
// CaretLine's scroll window.
//
// One owner: useCursor() keeps a single position, and every component that calls it overwrites
// the others on each commit, so only CaretHost calls it. Inputs report to the host; the host keeps
// whichever input reported last as the owner, and only the owner can clear it — an unfocused
// input rendering after the focused one must not hide the cursor.
// ---------------------------------------------------------------------------------------------

export type CaretPos = { x: number; y: number }

type CaretSink = { report: (owner: object, pos: CaretPos | undefined) => void }

const CaretContext = createContext<CaretSink | null>(null)

const samePos = (a: CaretPos | undefined, b: CaretPos | undefined) => a?.x === b?.x && a?.y === b?.y

// Wraps the whole UI once (cli.ts). `onCaret` observes every change of position — tests read the
// caret through it, because ink-testing-library renders in debug mode, which never emits cursor
// escapes.
export function CaretHost({ children, onCaret }: { children?: React.ReactNode; onCaret?: (pos: CaretPos | undefined) => void }) {
  const { setCursorPosition } = useCursor()
  const [pos, setPos] = useState<CaretPos | undefined>(undefined)
  const owner = useRef<object | null>(null)
  const sink = useMemo<CaretSink>(
    () => ({
      report(who, next) {
        if (next) {
          owner.current = who
          setPos((prev) => (samePos(prev, next) ? prev : next))
        } else if (owner.current === who) {
          owner.current = null
          setPos(undefined)
        }
      },
    }),
    [],
  )
  // Stored now, handed to Ink in useCursor's commit-phase effect. Ink re-applies the last committed
  // position on every frame, so the host need not re-render when only its children do.
  setCursorPosition(pos)
  const observe = useRef(onCaret)
  observe.current = onCaret
  const first = useRef(true)
  // A layout effect, so an observer sees the change in the same commit that makes it.
  useLayoutEffect(() => {
    // The initial "nothing" is not a change; every later value is, including going back to nothing.
    if (first.current && !pos) return
    first.current = false
    observe.current?.(pos)
  }, [pos?.x, pos?.y, pos === undefined])
  return React.createElement(CaretContext.Provider, { value: sink }, children)
}

// For the input that may hold the caret. Returns the ref for its <CaretAnchor>; `active` is the
// input's focus. Runs after every render of the input, which is when its layout can change — the
// text, the caret, or anything above it re-rendering the screen. A layout effect, because Ink has
// laid the frame out by then (resetAfterCommit runs before layout effects) and a report made here
// re-renders the host in the same task, so the cursor moves with the frame it belongs to.
export function useCaretAnchor(active: boolean) {
  const sink = useContext(CaretContext)
  const ref = useRef<DOMElement | null>(null)
  const id = useRef({})
  useLayoutEffect(() => {
    if (!sink) return
    const node = ref.current
    if (active && node?.yogaNode) {
      const { x, y } = measureElement(node)
      sink.report(id.current, { x, y })
    } else {
      sink.report(id.current, undefined)
    }
  })
  const release = useCallback(() => sink?.report(id.current, undefined), [sink])
  useLayoutEffect(() => release, [release])
  return ref
}

// Zero cells wide, one row tall, never shrunk or grown: placing it costs the line nothing, so the
// text reads exactly as it would without it.
export function CaretAnchor({ anchorRef }: { anchorRef: React.RefObject<DOMElement | null> }) {
  return React.createElement(Box, { ref: anchorRef, width: 0, height: 1, flexShrink: 0, flexGrow: 0 })
}

// ---------------------------------------------------------------------------------------------
// One line of an input, with the caret anchored in it.
// ---------------------------------------------------------------------------------------------

// The part of `line` shown in `width` cells around the caret at code-unit offset `col`. The caret
// stands on a cell — the grapheme after it, or the empty cell past the end — and that cell is always
// on screen: the head of the line while the caret is inside it, otherwise the window scrolled so the
// caret is on its last cell. Widths are terminal cells measured as Ink measures them (string-width),
// so the window fits exactly what Ink lays out: a two-cell character counts two and is never cut in
// half, and a grapheme cluster is never split. Callers render `before`, the anchor, then `after` —
// and since the result never exceeds `width`, the line never wraps away from its anchor.
//
// A pasted line can be enormous and this runs on every keystroke, so only the code units that can
// reach the window are segmented: every grapheme is at least one code unit and at most two cells,
// so `width` cells never need more than a few code units each — the slice allows 16 per cell, for
// long emoji clusters — and the grapheme at the cut, possibly a broken cluster, is dropped.
export function caretWindow(line: string, col: number, width: number): { before: string; after: string } {
  const at = Math.max(0, Math.min(line.length, col))
  if (width <= 0) return { before: '', after: '' }
  const reach = width * 16 + 16
  const headCut = at > reach
  const head = graphemes(headCut ? line.slice(at - reach, at) : line.slice(0, at))
  if (headCut) head.shift()
  const tailCut = line.length - at > reach
  const tail = graphemes(tailCut ? line.slice(at, at + reach) : line.slice(at))
  if (tailCut) tail.pop()
  const caretCell = Math.max(1, tail.length ? stringWidth(tail[0]!) : 1)
  if (caretCell > width) return { before: '', after: '' }
  // Before the caret: everything when the whole head fits beside the caret's cell, otherwise the
  // longest run of graphemes ending at the caret that does.
  let used = 0
  let start = head.length
  while (start > 0) {
    const w = stringWidth(head[start - 1]!)
    if (used + w + caretCell > width) break
    used += w
    start--
  }
  // After the caret: as much as fills the rest.
  let end = 0
  while (end < tail.length) {
    const w = stringWidth(tail[end]!)
    if (used + w > width) break
    used += w
    end++
  }
  return { before: head.slice(start).join(''), after: tail.slice(0, end).join('') }
}

type CaretLineProps = {
  text: string
  // Code-unit offset of the caret in `text`.
  cursor: number
  // The cells the line may take; it is scrolled to fit and never wraps.
  width: number
  // Whether this line holds the caret (its input is focused and the caret is on this line).
  active: boolean
  // Shown dim while `text` is empty, the caret on its first cell.
  placeholder?: string
}

// `text` scrolled to `width` around the caret, with the caret's anchor between the two halves. Put it
// in a row after whatever precedes the text (a prompt, a label): the anchor's measured position is
// the caret's cell whatever that is.
export function CaretLine({ text, cursor, width, active, placeholder }: CaretLineProps) {
  const anchorRef = useCaretAnchor(active)
  const anchor = React.createElement(CaretAnchor, { key: 'caret', anchorRef })
  if (!text && placeholder) {
    return React.createElement(
      Box,
      { flexShrink: 0 },
      anchor,
      React.createElement(Text, { key: 'placeholder', dimColor: true }, caretWindow(placeholder, 0, width).after),
    )
  }
  const { before, after } = caretWindow(text, cursor, width)
  return React.createElement(
    Box,
    { flexShrink: 0 },
    React.createElement(Text, { key: 'before' }, before),
    anchor,
    React.createElement(Text, { key: 'after' }, after),
  )
}

// Draws the terminal's cursor into an Ink frame (with its colour codes) the way a terminal shows a
// block cursor: the character on the caret cell in inverse video, or an inverse blank past the end
// of the line. For previews and screenshots only — a frame never contains the cursor, and the app
// itself leaves drawing it to the terminal.
export function paintCaret(frame: string, pos: CaretPos | undefined): string {
  if (!pos) return frame
  const lines = frame.split('\n')
  while (lines.length <= pos.y) lines.push('')
  let cells = 0
  let out = ''
  let placed = false
  // Colour codes and text alternate; only text takes cells.
  for (const token of lines[pos.y]!.split(/(\x1b\[[0-9;]*m)/)) {
    if (!token) continue
    if (placed || token.startsWith('\x1b')) {
      out += token
      continue
    }
    for (const g of graphemes(token)) {
      if (!placed && cells >= pos.x) {
        out += `\x1b[7m${g}\x1b[27m`
        placed = true
      } else {
        out += g
      }
      cells += stringWidth(g)
    }
  }
  if (!placed) out += ' '.repeat(Math.max(0, pos.x - cells)) + '\x1b[7m \x1b[27m'
  lines[pos.y] = out
  return lines.join('\n')
}
