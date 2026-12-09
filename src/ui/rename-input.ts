import React, { useState } from 'react'
import { Box, Text, useInput } from 'ink'
import { stripEscapeResidue } from '../text-utils.ts'
import { atEnd, backspaceAt, deleteForwardAt, insertAt, killToStart, killWordBack, motionOf, move, type TextCursor } from '../text-cursor.ts'
import { CaretLine } from './caret.ts'
import { parseMouseEvents } from './mouse.ts'

const LABEL = 'Rename: '
const KEYS = ' (⏎ save · esc cancel)'

// The ^r rename prompt. App owns what a submitted title does; this only edits it.
export function RenameInput({ initial, onSubmit, onCancel, columns = 80 }: { initial: string; onSubmit: (title: string) => void; onCancel: () => void; columns?: number }): React.ReactElement {
  const [edit, setEdit] = useState<TextCursor>(() => atEnd(initial))
  const text = edit.text
  useInput((input, key) => {
    if (key.escape || (key.ctrl && input === 'c')) return onCancel()
    if (key.return) return text.trim() && onSubmit(text.trim())
    if (parseMouseEvents(input).length) return // mouse sequences are not text
    const motion = motionOf(input, key) // #134: same caret and word motion as the prompt
    if (motion) return setEdit((s) => move(s, motion))
    // #188: the field opens prefilled with the current title, so clearing it has to be one key.
    if (key.ctrl && input === 'u') setEdit(killToStart)
    else if (key.ctrl && input === 'w') setEdit(killWordBack)
    else if (key.backspace) setEdit(backspaceAt)
    else if (key.delete) setEdit(deleteForwardAt)
    else if (input && !key.ctrl && !key.meta) {
      // #112.3: strip control bytes / escape residue the same way the dispatch input does, so a
      // paste can't land C0 bytes verbatim in the title sent to the server.
      const text = stripEscapeResidue(input.replace(/[\r\n]+/g, ' ').replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, ''))
      if (text) setEdit((s) => insertAt(s, text))
    }
  })
  // The caret is the terminal's own cursor (ui/caret.ts). The title scrolls in what the label and
  // the key hints leave of the row, so a long one never wraps them away.
  return React.createElement(
    Box,
    null,
    React.createElement(Text, null, LABEL),
    React.createElement(CaretLine, { text: edit.text, cursor: edit.cursor, width: Math.max(8, columns - LABEL.length - KEYS.length), active: true }),
    React.createElement(Text, null, KEYS),
  )
}
