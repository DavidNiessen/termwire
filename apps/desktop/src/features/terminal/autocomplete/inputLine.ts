// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Finds the command line the user is typing at the prompt, from what the terminal shows.
 *
 * With shell integration, OSC 133;B marks where input starts. Without it, the prompt is
 * recognised by its usual terminator (`$ `, `# `, `% `, `> `, `❯ `). Reading the screen
 * rather than recording keystrokes keeps line editing, history recall and the shell's own
 * completion in step.
 */

/** The parts of xterm's `IBuffer` this needs. */
export interface BufferLike {
  readonly type: 'normal' | 'alternate';
  readonly cursorX: number;
  readonly cursorY: number;
  readonly baseY: number;
  getLine(y: number): LineLike | undefined;
}

export interface LineLike {
  readonly isWrapped: boolean;
  translateToString(trimRight?: boolean, startColumn?: number, endColumn?: number): string;
}

/** Where input started (absolute buffer row and column), from OSC 133;B. */
export interface InputMark {
  line: number;
  col: number;
}

export interface InputLine {
  line: string;
  /** Cursor position in `line`, in UTF-16 code units. */
  cursor: number;
}

/**
 * A command at a marked prompt with where its lines are on screen. A command can have several
 * lines (Shift+Enter, or a pasted one): `line` holds them separated by `\n`, and `starts` where
 * each one starts (absolute buffer row and column; after the first, past the shell's
 * continuation prompt).
 */
export interface InputLayout extends InputLine {
  starts: { row: number; col: number }[];
}

export interface ReadOptions {
  /** What the shell draws before each line after the first (PowerShell's `>> `). */
  continuation?: string;
  /** Rows below the mark the command was seen to reach (the cursor was there). */
  rows?: number;
}

/** Rows a single command line may span before it is not worth completing. */
const MAX_ROWS = 12;
/**
 * Rows a command at a marked prompt may span: the mark says where it starts, so a long one
 * (many lines typed with Shift+Enter) is still all of it.
 */
const MAX_MARKED_ROWS = 500;
const PROMPT_ENDS = ['$ ', '# ', '% ', '> ', '❯ ', '» '];
/** A prompt is expected near the start of its row. */
const PROMPT_WINDOW = 120;

/**
 * The input line at the cursor, or `null` when there is nothing to complete. At a marked
 * prompt, all lines of the command (see [`readLayout`]).
 */
export function readInput(
  buf: BufferLike,
  mark: InputMark | null,
  opts: ReadOptions = {},
): InputLine | null {
  if (mark) {
    const layout = readLayout(buf, mark, opts);
    return layout ? { line: layout.line, cursor: layout.cursor } : null;
  }
  if (buf.type === 'alternate') return null;
  const row = buf.baseY + buf.cursorY;
  const current = buf.getLine(row);
  if (!current) return null;

  let start = row;
  while (start > 0 && row - start < MAX_ROWS && buf.getLine(start)?.isWrapped) start--;

  let before = '';
  for (let y = start; y < row; y++) before += buf.getLine(y)?.translateToString(false) ?? '';
  before += current.translateToString(false, 0, buf.cursorX);
  let after = current.translateToString(true, buf.cursorX);
  for (let y = row + 1; y - row < MAX_ROWS && buf.getLine(y)?.isWrapped; y++) {
    after += buf.getLine(y)?.translateToString(true) ?? '';
  }

  const window = before.slice(0, PROMPT_WINDOW);
  let end = -1;
  for (const p of PROMPT_ENDS) {
    const i = window.indexOf(p);
    if (i >= 0 && (end < 0 || i + p.length < end)) end = i + p.length;
  }
  // cmd.exe: `C:\Users\me>` with the input right after the `>`.
  const cmd = /^[A-Za-z]:\\[^>]*>/.exec(window);
  if (cmd && (end < 0 || cmd[0].length < end)) end = cmd[0].length;
  if (end < 0) return null;
  before = before.slice(end);
  // Cells a shell cleared by writing spaces are not trimmed by xterm; they are not input.
  after = after.replace(/\s+$/, '');
  return { line: before + after, cursor: before.length };
}

/**
 * The command typed at the prompt that shell integration marked (OSC 133;B at `mark`), with
 * where its lines are. It goes on over wrapped rows, and over rows that start a new line of it
 * down to the cursor's row, or to the last row it was seen to reach (`opts.rows`) when the
 * cursor went back up: rows under the cursor can also hold a completion list.
 */
export function readLayout(
  buf: BufferLike,
  mark: InputMark,
  opts: ReadOptions = {},
): InputLayout | null {
  if (buf.type === 'alternate') return null;
  const row = buf.baseY + buf.cursorY;
  if (!buf.getLine(row)) return null;
  if (mark.line > row || row - mark.line > MAX_MARKED_ROWS) return null;
  let last = Math.max(row, mark.line + Math.min(opts.rows ?? 0, MAX_MARKED_ROWS));
  while (last - mark.line < MAX_MARKED_ROWS && buf.getLine(last + 1)?.isWrapped) last++;
  const cont = opts.continuation ?? '';

  let line = '';
  let cursor = -1;
  const starts: InputLayout['starts'] = [];
  for (let y = mark.line; y <= last; y++) {
    const l = buf.getLine(y);
    if (!l) break;
    const full = l.translateToString(false);
    let col = 0;
    if (y === mark.line) {
      col = mark.col;
      starts.push({ row: y, col });
    } else if (!l.isWrapped) {
      line += '\n';
      if (cont && full.startsWith(cont)) col = columns(cont);
      starts.push({ row: y, col });
    }
    const from = columnIndex(full, col);
    const text = full.slice(from);
    // The end of a row is part of the command only where the next row goes on from it.
    const ends = y === last || !buf.getLine(y + 1)?.isWrapped;
    if (y === row) {
      const at = Math.max(0, columnIndex(full, buf.cursorX) - from);
      cursor = line.length + at;
      line += text.slice(0, at) + (ends ? text.slice(at).replace(/\s+$/, '') : text.slice(at));
    } else {
      line += ends ? text.replace(/\s+$/, '') : text;
    }
  }
  if (cursor < 0) return null;
  // Empty lines under the cursor are part of it as far as it was seen to reach (`opts.rows`).
  return { line, cursor, starts };
}

/** The line of a multi-line command the cursor is on, and where it starts in `input`. */
export function lineAtCursor(input: InputLine): InputLine & { offset: number } {
  const offset = input.line.lastIndexOf('\n', input.cursor - 1) + 1;
  const end = input.line.indexOf('\n', input.cursor);
  return {
    line: input.line.slice(offset, end < 0 ? undefined : end),
    cursor: input.cursor - offset,
    offset,
  };
}

/** Terminal columns taken by `s` (wide characters take two). */
function columns(s: string): number {
  let n = 0;
  for (const ch of s) n += isWide(ch) ? 2 : 1;
  return n;
}

/**
 * String index of terminal column `col` in a row's text. Wide characters fill two columns but
 * are one string position, so count them as xterm lays them out.
 */
function columnIndex(text: string, col: number): number {
  let column = 0;
  let i = 0;
  for (const ch of text) {
    if (column >= col) break;
    column += isWide(ch) ? 2 : 1;
    i += ch.length;
  }
  return i;
}

function isWide(ch: string): boolean {
  const c = ch.codePointAt(0) ?? 0;
  return (
    (c >= 0x1100 && c <= 0x115f) ||
    (c >= 0x2e80 && c <= 0xa4cf) ||
    (c >= 0xac00 && c <= 0xd7a3) ||
    (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0xfe30 && c <= 0xfe4f) ||
    (c >= 0xff00 && c <= 0xff60) ||
    (c >= 0xffe0 && c <= 0xffe6) ||
    (c >= 0x1f300 && c <= 0x1faff) ||
    (c >= 0x20000 && c <= 0x3fffd)
  );
}

/** The word before the cursor (as typed, quotes included), for hiding exact matches. */
export function wordBefore(input: InputLine): string {
  const head = input.line.slice(0, input.cursor);
  const m = /\S*$/.exec(head);
  return m ? m[0] : '';
}
