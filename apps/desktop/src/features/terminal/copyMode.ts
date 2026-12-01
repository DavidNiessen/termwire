// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Copy mode: moves a cursor through the scrollback with vi-style keys and selects text with
 * it, without the mouse.
 *
 * - `h j k l` / arrows move, `w b e` by word, `0 ^ $` within the line, `g G` to the top and
 *   bottom, `H M L` to the top, middle and bottom of the screen, `Ctrl+U/D` half a page and
 *   `Ctrl+B/F` / PageUp / PageDown a page;
 * - `v` selects characters, `V` whole lines; `o` jumps to the other end of the selection;
 * - `y` or Enter copies the selection (or the line under the cursor) and leaves, `Esc`
 *   clears the selection or leaves, `q` leaves.
 *
 * Positions are absolute buffer rows and columns, as xterm counts them.
 */

export interface Pos {
  row: number;
  col: number;
}

export interface CopyState {
  cursor: Pos;
  /** Where the selection started, if one is being made. */
  anchor: Pos | null;
  /** `V`: the selection covers whole lines. */
  lines: boolean;
}

/** What copy mode reads from the terminal. */
export interface CopyContext {
  /** Text of a buffer row (cells as characters, trailing blanks kept). */
  text: (row: number) => string;
  /** Rows in the buffer. */
  length: number;
  cols: number;
  /** The first row on screen and how many fit. */
  viewportY: number;
  rows: number;
}

export type CopyResult =
  | { kind: 'move'; state: CopyState }
  | { kind: 'copy'; state: CopyState }
  | { kind: 'exit' }
  | { kind: 'ignore' };

export interface CopyKey {
  key: string;
  ctrl?: boolean;
}

const isWord = (ch: string | undefined) => ch !== undefined && /[\p{L}\p{N}_]/u.test(ch);
const isBlank = (ch: string | undefined) => ch === undefined || /\s/.test(ch);

/** The class of the character at a position: 0 blank, 1 word, 2 punctuation. */
function classAt(ctx: CopyContext, p: Pos): number {
  const ch = ctx.text(p.row)[p.col];
  return isBlank(ch) ? 0 : isWord(ch) ? 1 : 2;
}

/** The position one character on (`dir` 1) or back (-1), across rows; `null` at an end. */
function step(ctx: CopyContext, p: Pos, dir: 1 | -1): Pos | null {
  if (dir === 1) {
    if (p.col < ctx.cols - 1) return { row: p.row, col: p.col + 1 };
    return p.row < ctx.length - 1 ? { row: p.row + 1, col: 0 } : null;
  }
  if (p.col > 0) return { row: p.row, col: p.col - 1 };
  return p.row > 0 ? { row: p.row - 1, col: ctx.cols - 1 } : null;
}

/** `w`: the start of the next word. */
export function nextWordStart(ctx: CopyContext, p: Pos): Pos {
  const start = classAt(ctx, p);
  let cur: Pos | null = p;
  // Leave the current word, then skip blanks.
  while (cur && start !== 0 && classAt(ctx, cur) === start) cur = step(ctx, cur, 1);
  while (cur && classAt(ctx, cur) === 0) cur = step(ctx, cur, 1);
  return cur ?? p;
}

/** `b`: the start of this word, or of the one before. */
export function prevWordStart(ctx: CopyContext, p: Pos): Pos {
  let cur = step(ctx, p, -1);
  while (cur && classAt(ctx, cur) === 0) cur = step(ctx, cur, -1);
  if (!cur) return p;
  const cls = classAt(ctx, cur);
  for (let prev = step(ctx, cur, -1); prev && classAt(ctx, prev) === cls;) {
    cur = prev;
    prev = step(ctx, prev, -1);
  }
  return cur;
}

/** `e`: the end of this word, or of the next one. */
export function wordEnd(ctx: CopyContext, p: Pos): Pos {
  let cur = step(ctx, p, 1);
  while (cur && classAt(ctx, cur) === 0) cur = step(ctx, cur, 1);
  if (!cur) return p;
  const cls = classAt(ctx, cur);
  for (let next = step(ctx, cur, 1); next && classAt(ctx, next) === cls;) {
    cur = next;
    next = step(ctx, next, 1);
  }
  return cur;
}

/** The last column with text on `row` (0 for an empty row). */
function lineEnd(ctx: CopyContext, row: number): number {
  return Math.max(0, ctx.text(row).replace(/\s+$/, '').length - 1);
}

function clampRow(ctx: CopyContext, row: number): number {
  return Math.max(0, Math.min(ctx.length - 1, row));
}

/** The cursor after `key`, or `null` when the key is no motion. */
export function motion(ctx: CopyContext, p: Pos, k: CopyKey): Pos | null {
  const half = Math.max(1, Math.floor(ctx.rows / 2));
  const vertical = (row: number): Pos => {
    const r = clampRow(ctx, row);
    return { row: r, col: Math.min(p.col, ctx.cols - 1) };
  };
  if (k.ctrl) {
    switch (k.key) {
      case 'u':
        return vertical(p.row - half);
      case 'd':
        return vertical(p.row + half);
      case 'b':
        return vertical(p.row - ctx.rows);
      case 'f':
        return vertical(p.row + ctx.rows);
      default:
        return null;
    }
  }
  switch (k.key) {
    case 'h':
    case 'ArrowLeft':
      return { row: p.row, col: Math.max(0, p.col - 1) };
    case 'l':
    case 'ArrowRight':
      return { row: p.row, col: Math.min(ctx.cols - 1, p.col + 1) };
    case 'k':
    case 'ArrowUp':
      return vertical(p.row - 1);
    case 'j':
    case 'ArrowDown':
      return vertical(p.row + 1);
    case 'PageUp':
      return vertical(p.row - ctx.rows);
    case 'PageDown':
      return vertical(p.row + ctx.rows);
    case 'w':
      return nextWordStart(ctx, p);
    case 'b':
      return prevWordStart(ctx, p);
    case 'e':
      return wordEnd(ctx, p);
    case '0':
    case 'Home':
      return { row: p.row, col: 0 };
    case '^': {
      const m = /\S/.exec(ctx.text(p.row));
      return { row: p.row, col: m ? m.index : 0 };
    }
    case '$':
    case 'End':
      return { row: p.row, col: lineEnd(ctx, p.row) };
    case 'g':
      return { row: 0, col: 0 };
    case 'G':
      return { row: ctx.length - 1, col: 0 };
    case 'H':
      return { row: ctx.viewportY, col: 0 };
    case 'M':
      return { row: clampRow(ctx, ctx.viewportY + Math.floor(ctx.rows / 2)), col: 0 };
    case 'L':
      return { row: clampRow(ctx, ctx.viewportY + ctx.rows - 1), col: 0 };
    default:
      return null;
  }
}

/** Handles one key in copy mode. */
export function copyKey(ctx: CopyContext, s: CopyState, k: CopyKey): CopyResult {
  const moved = motion(ctx, s.cursor, k);
  if (moved) return { kind: 'move', state: { ...s, cursor: moved } };
  if (k.ctrl) return k.key === 'c' ? { kind: 'exit' } : { kind: 'ignore' };
  switch (k.key) {
    case 'v':
      return {
        kind: 'move',
        state:
          s.anchor && !s.lines
            ? { ...s, anchor: null }
            : { ...s, anchor: s.anchor ?? s.cursor, lines: false },
      };
    case 'V':
      return {
        kind: 'move',
        state:
          s.anchor && s.lines
            ? { ...s, anchor: null, lines: false }
            : { ...s, anchor: s.anchor ?? s.cursor, lines: true },
      };
    case 'o':
      return s.anchor
        ? { kind: 'move', state: { ...s, anchor: s.cursor, cursor: s.anchor } }
        : { kind: 'ignore' };
    case 'y':
    case 'Enter':
      return { kind: 'copy', state: s };
    case 'Escape':
      return s.anchor
        ? { kind: 'move', state: { ...s, anchor: null, lines: false } }
        : { kind: 'exit' };
    case 'q':
      return { kind: 'exit' };
    default:
      return { kind: 'ignore' };
  }
}

/** The selected range, in reading order (`end` inclusive); the cursor's line without one. */
export function selectionRange(ctx: CopyContext, s: CopyState): { start: Pos; end: Pos } {
  const a = s.anchor ?? s.cursor;
  const b = s.cursor;
  const [start, end] = a.row < b.row || (a.row === b.row && a.col <= b.col) ? [a, b] : [b, a];
  if (s.lines || !s.anchor) {
    return { start: { row: start.row, col: 0 }, end: { row: end.row, col: ctx.cols - 1 } };
  }
  return { start, end };
}

/** Cells from `start` to `end` inclusive, for xterm's `select(col, row, length)`. */
export function selectionLength(ctx: CopyContext, r: { start: Pos; end: Pos }): number {
  return (r.end.row - r.start.row) * ctx.cols + (r.end.col - r.start.col) + 1;
}
