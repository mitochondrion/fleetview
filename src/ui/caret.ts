import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Box, Text, measureElement, useCursor, type DOMElement } from 'ink'
import type { CaretParts } from '../text-cursor.ts'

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
  useEffect(() => {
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
