import React from 'react'
import { Box, Text } from 'ink'
import { truncateGraphemes } from '../text-utils.ts'
import { CaretLine } from './caret.ts'
import { theme } from './theme.ts'
import type { SuggestionList } from './view-types.ts'

// Agent view's input is always focused and always visible; it is the home row of the whole screen.
// Text state lives in App, not here — App's single useInput handler has to decide whether a
// keypress is text or a command (Enter dispatches with text, attaches without), so splitting the
// state across two components would mean two sources of truth for that decision.

// Pure so the footer can be asserted without rendering Ink. `empty` drives the Enter/Space verbs:
// with text they act on the input, without text they act on the selected row.
// Kept under 80 columns deliberately. The previous version ran to 109 and wrapped to a second row
// that App had not reserved, so the frame was a row taller than the terminal and scrolled the top
// of the roster out of the repaint region. The full list lives behind `?`, which is where agent
// view puts it too.
// `attachable` false: the dispatch goes to a process backend, whose headless run can't be attached
// to until it finishes, so ⌥⏎ is not offered.
export function hints({ empty, view, kind, attachable = true }: { empty: boolean; view: string; kind?: string; attachable?: boolean }) {
  if (kind === 'filter') return 'filtering · esc clears'
  const verb = kind === 'shell' ? '⏎ run shell job' : attachable ? '⏎ dispatch · ⌥⏎ +attach' : '⏎ dispatch'
  const primary = empty ? '⏎ attach · space peek' : verb
  const fleetviewOnly = view === 'browse' ? '^a add/remove · ^b back' : '^b browse'
  return `${primary} · ↑↓ move · ${fleetviewOnly} · ^x stop · ? help`
}

// How many physical rows the prompt itself occupies. `^j` puts real newlines in the input, and App
// reserves screen space by counting rows — so this is the one place that decides, and both the
// reservation and the render read it rather than agreeing by coincidence.
const MAX_INPUT_ROWS = 5
export const inputRows = (value: string) => Math.min(MAX_INPUT_ROWS, Math.max(1, value.split('\n').length))

// The bordered box adds its top and bottom rows on top of inputRows(). App's row reservation
// reads this rather than hard-coding 2, same contract as HEADER_ROWS.
export const INPUT_BOX_ROWS = 2

// Every line here is one physical row, truncated rather than wrapped: App reserves rows by
// counting them, so a wrap silently makes the frame taller than the terminal.
export type DispatchInputProps = {
  value: string
  // 'main' | 'browse' as App uses them, but the footer only ever compares against 'browse', so any
  // future view name renders the default hints rather than failing to typecheck.
  view: string
  notice?: string | null
  // What parseInput made of the text — 'dispatch' | 'shell' | 'filter' | 'empty'. Optional because
  // the hints have a default reading ("⏎ dispatch") for an unclassified input.
  kind?: string
  // Whether ⌥⏎ can attach to what this text would dispatch (see hints). Defaults to true.
  attachable?: boolean
  suggestions?: SuggestionList | null
  columns?: number
  focused?: boolean
  // Caret offset into `value` in code units (#134). Defaults to the end, which is where every
  // caller that has no caret of its own (previews, screenshots) wants it.
  cursor?: number
}

export function DispatchInput({ value, view, notice, kind, attachable, suggestions, columns = 80, focused = true, cursor }: DispatchInputProps) {
  const empty = value.length === 0
  const fit = (text: string) => truncateGraphemes(text, Math.max(8, columns))
  // The box is max(8, columns) wide; its border takes 2 cells and the prompt 2 more. Each line
  // scrolls inside what is left (CaretLine), so none ever wraps.
  const lineWidth = Math.max(8, columns) - 4
  // MAX_INPUT_ROWS lines around the caret: a long pasted or hand-written prompt scrolls, exactly
  // as a single line scrolls horizontally, and the caret stays visible either way.
  const lines = value.split('\n')
  const at = Math.max(0, Math.min(value.length, cursor ?? value.length))
  const caretLine = value.slice(0, at).split('\n').length - 1
  const caretCol = at - (value.lastIndexOf('\n', at - 1) + 1)
  const first = Math.min(Math.max(0, lines.length - MAX_INPUT_ROWS), caretLine)
  const shown = lines.slice(first, first + MAX_INPUT_ROWS)
  return React.createElement(
    Box,
    { flexDirection: 'column' },
    notice ? React.createElement(Text, { color: theme.warn }, fit(notice)) : null,
    // "Typing `@` lists these targets" / "`/<command>` Suggest skills and commands". Tab applies
    // the first one.
    ...(suggestions?.matches ?? []).map((m) =>
      React.createElement(
        Box,
        { key: `${m.kind}:${m.name}`, gap: 1 },
        React.createElement(Text, { color: m.kind === 'agent' ? theme.info : m.kind === 'repo' ? theme.accent : undefined }, `  ${suggestions?.sigil}${m.name}`),
        React.createElement(Text, { dimColor: true }, m.kind),
      ),
    ),
    // The box is what makes the input the obvious home row of the screen. Rounded, and its border
    // answers "is this input live": dim while empty, accent the moment it holds text — the same
    // signal a focus ring gives a form field. The border's 2 rows are INPUT_BOX_ROWS in App's
    // reservation, and its 2 columns come out of each line's width above.
    React.createElement(
      Box,
      {
        flexDirection: 'column',
        borderStyle: 'round',
        // Plain and dim, always (John's polish pass — no colored focus ring): the input is
        // always live for typing, so a focus state would be a lie.
        borderDimColor: true,
        width: Math.max(8, columns),
      },
      // The caret is the terminal's own cursor (ui/caret.ts), anchored in the caret's line: on the
      // placeholder's first letter while the prompt is empty, nowhere while it is unfocused.
      ...shown.map((line: string, i: number) =>
        React.createElement(
          Box,
          { key: `line${first + i}` },
          React.createElement(Text, { dimColor: empty || i > 0 }, i === 0 ? '❯ ' : '  '),
          React.createElement(CaretLine, {
            text: line,
            cursor: first + i === caretLine ? caretCol : line.length,
            width: lineWidth,
            active: focused && first + i === caretLine,
            placeholder: empty ? 'describe a task and press ⏎' : undefined,
          }),
        ),
      ),
    ),
    React.createElement(Text, { dimColor: true }, fit(hints({ empty, view, kind, attachable }))),
  )
}
