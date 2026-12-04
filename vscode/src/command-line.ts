/*
 * Splits what the user types into arguments, so that wt gets them as an array
 * and no shell ever interprets them.
 */

/** The arguments of a command line, or why it cannot be split. */
export type SplitResult = { args: string[] } | { error: string }

/** A piece of an argument, read from `text`, and where the rest of the text starts. */
type Piece = { text: string, end: number } | { error: string }

/** Characters that a backslash escapes inside double quotes, as in a POSIX shell. */
const escapedInDoubleQuotes = '"\\$`'

/** Reads the text between double quotes, from just after the opening one. */
function doubleQuoted(text: string, start: number): Piece {
  let piece = ''
  for (let index = start; index < text.length; index++) {
    const char = text[index]
    const next = text.at(index + 1)
    if (char === '"')
      return { text: piece, end: index + 1 }
    if (char === '\\' && next !== undefined && escapedInDoubleQuotes.includes(next)) {
      piece += next
      index++
    }
    else {
      piece += char
    }
  }
  return { error: 'Close the double quote.' }
}

/** Reads a quoted text, a character after a backslash, or a plain character. */
function piece(text: string, index: number): Piece {
  const char = text[index]
  if (char === '\'') {
    const end = text.indexOf('\'', index + 1)
    return end === -1
      ? { error: 'Close the single quote.' }
      : {
          text: text.slice(index + 1, end),
          end: end + 1,
        }
  }
  if (char === '"')
    return doubleQuoted(text, index + 1)
  return char === '\\' && index + 1 < text.length
    ? { text: text[index + 1], end: index + 2 }
    : { text: char, end: index + 1 }
}

/**
 * Splits a command line into arguments like a POSIX shell, but expands
 * nothing. Whitespace separates arguments. Single quotes keep everything up to
 * the next single quote. Double quotes keep everything up to the next double
 * quote, except that a backslash escapes `"`, `\`, `$` and `` ` ``. Outside
 * quotes, a backslash escapes the next character. `$`, `*`, `~`, `|`, `;` and
 * the like are passed on as they are.
 */
export function splitCommandLine(text: string): SplitResult {
  const args: string[] = []
  /** The argument being read, or undefined between arguments. */
  let current: string | undefined
  let index = 0
  while (index < text.length) {
    if (/\s/.test(text[index])) {
      if (current !== undefined)
        args.push(current)
      current = undefined
      index++
      continue
    }
    const read = piece(text, index)
    if ('error' in read)
      return read
    current = (current ?? '') + read.text
    index = read.end
  }
  if (current !== undefined)
    args.push(current)
  return { args }
}
