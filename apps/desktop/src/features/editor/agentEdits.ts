// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Applying an AI agent's accepted proposal to a document: the smallest single replacement
 * that turns the current text into the proposed one, so the cursor, folds and marks outside
 * the changed region stay where they are and the change is one step to undo.
 */

export interface TextEdit {
  /** Offsets into the current text (UTF-16 code units, as JavaScript and Monaco count). */
  start: number;
  end: number;
  text: string;
}

/** The one replacement that turns `current` into `next`, or `null` if they are the same. */
export function minimalEdit(current: string, next: string): TextEdit | null {
  if (current === next) return null;
  const max = Math.min(current.length, next.length);
  let head = 0;
  while (head < max && current.charCodeAt(head) === next.charCodeAt(head)) head++;
  // Never split a surrogate pair.
  if (head > 0 && isHighSurrogate(current.charCodeAt(head - 1))) head--;
  let tail = 0;
  while (
    tail < max - head &&
    current.charCodeAt(current.length - 1 - tail) === next.charCodeAt(next.length - 1 - tail)
  )
    tail++;
  if (tail > 0 && isLowSurrogate(current.charCodeAt(current.length - tail))) tail--;
  return {
    start: head,
    end: current.length - tail,
    text: next.slice(head, next.length - tail),
  };
}

function isHighSurrogate(c: number): boolean {
  return c >= 0xd800 && c <= 0xdbff;
}

function isLowSurrogate(c: number): boolean {
  return c >= 0xdc00 && c <= 0xdfff;
}

/** Line and column (1-based) of `offset` in `text` whose lines end with `\n`. */
export function positionAt(text: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  for (let i = text.indexOf('\n'); i >= 0 && i < offset; i = text.indexOf('\n', i + 1)) {
    line++;
    lineStart = i + 1;
  }
  return { line, column: offset - lineStart + 1 };
}
