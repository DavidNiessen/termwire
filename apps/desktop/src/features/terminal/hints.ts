// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Hint mode (quick select): finds the things worth grabbing on screen — links, IP addresses,
 * file paths, UUIDs, git commits and other hex ids — and gives each a short label to type.
 * Typing a label copies the text; with Shift it is put on the prompt (a link is opened).
 *
 * Matching works on the text of logical lines (wrapped rows joined), so a link that wraps
 * is found whole; `positions` maps each character back to its cell for drawing the labels.
 */
import type { IBufferCell } from '@xterm/xterm';

export type HintKind = 'url' | 'uuid' | 'ip' | 'path' | 'hash';

export interface Match {
  start: number;
  end: number;
  kind: HintKind;
  text: string;
}

export interface Hint {
  label: string;
  kind: HintKind;
  text: string;
  /** Viewport row and column of the first cell. */
  row: number;
  col: number;
  /** Where it is outside the terminal (a card of block rendering), relative to the overlay. */
  box?: { left: number; top: number; width: number; height: number };
}

/** Labels are typed with these keys, home row first. */
export const LABEL_KEYS = 'asdfjklghqwertyuiopzxcvbnm';

const PATTERNS: [HintKind, RegExp][] = [
  ['url', /\b(?:https?|ftp|file|ssh|sftp):\/\/[^\s<>"'`]+/gi],
  ['uuid', /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi],
  ['ip', /(?<![\w.:])(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?(?:\/\d{1,2})?(?![\w.])/g],
  ['ip', /(?<![\w:])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![\w:])/gi],
  [
    'path',
    /(?<![\w/~.-])(?:~|\.{1,2})?\/?(?:[\w.@%+-]+\/)+[\w.@%+-]*(?::\d+(?::\d+)?)?|(?<![\w/])~\/[\w.@%+-]*/g,
  ],
  ['hash', /\b[0-9a-f]{7,64}\b/g],
];

/** Closing punctuation that ends a sentence rather than a link. */
function trimUrl(s: string): string {
  let out = s.replace(/[.,;:!?'"]+$/, '');
  for (const [open, close] of [
    ['(', ')'],
    ['[', ']'],
    ['{', '}'],
  ] as const) {
    while (out.endsWith(close) && out.split(open).length < out.split(close).length) {
      out = out.slice(0, -1);
    }
  }
  return out;
}

function validIp(s: string): boolean {
  if (s.includes('.')) {
    const host = s.split(/[:/]/)[0] ?? '';
    return host.split('.').every((o) => Number(o) <= 255 && !(o.length > 1 && o.startsWith('0')));
  }
  // IPv6: at least one hex letter or a `::`, so clock times (12:30:45) are not taken.
  return (s.includes('::') || /[a-f]/i.test(s)) && /[0-9a-f]/i.test(s.replace(/:/g, ''));
}

function validPath(s: string): boolean {
  const bare = s.replace(/:\d+(?::\d+)?$/, '');
  if (bare === '/' || bare === './' || bare === '../' || bare.length < 3) return false;
  // Not a fraction (1/2) or a date (12/05).
  if (!/[A-Za-z_~.]/.test(bare)) return false;
  // A relative path with one slash is only taken with a file extension (`src/main.rs`), so
  // words like GNU/Linux or and/or are not.
  const anchored = /^(?:~|\.{1,2})?\//.test(bare);
  const slashes = bare.split('/').length - 1;
  return anchored || slashes >= 2 || /\.[A-Za-z0-9]{1,8}$/.test(bare);
}

function validHash(s: string): boolean {
  return /[a-f]/.test(s) && /\d/.test(s);
}

/** File paths in `text` (as hint mode finds them: with a slash, or `~/…`). */
export function findPaths(text: string): Match[] {
  return findMatches(text).filter((m) => m.kind === 'path');
}

/** What to offer in `text`, earlier kinds winning where matches overlap. */
export function findMatches(text: string): Match[] {
  const taken: [number, number][] = [];
  const out: Match[] = [];
  const free = (a: number, b: number) => taken.every(([x, y]) => b <= x || a >= y);
  for (const [kind, re] of PATTERNS) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      let s = m[0];
      if (kind === 'url') s = trimUrl(s);
      if (kind === 'path') s = s.replace(/[.,;:]+$/, '');
      const start = m.index;
      const end = start + s.length;
      if (!s || !free(start, end)) continue;
      if (kind === 'ip' && !validIp(s)) continue;
      if (kind === 'path' && !validPath(s)) continue;
      if (kind === 'hash' && !validHash(s)) continue;
      taken.push([start, end]);
      out.push({ start, end, kind, text: s });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/**
 * Labels for `n` distinct texts: all the same length, so none is the start of another and a
 * label is done as soon as it is typed out.
 */
export function makeLabels(n: number, keys = LABEL_KEYS): string[] {
  if (n <= 0) return [];
  let len = 1;
  while (keys.length ** len < n) len++;
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    let label = '';
    let v = i;
    for (let k = 0; k < len; k++) {
      label = (keys[v % keys.length] ?? '') + label;
      v = Math.floor(v / keys.length);
    }
    out.push(label);
  }
  return out;
}

/** A logical line: text with the viewport cell of each UTF-16 unit. */
export interface ScreenLine {
  text: string;
  positions: { row: number; col: number }[];
}

/** The parts of xterm's buffer this reads. */
export interface HintBuffer {
  readonly viewportY: number;
  getLine(y: number):
    | {
        readonly isWrapped: boolean;
        readonly length: number;
        getCell(x: number, cell?: IBufferCell): IBufferCell | undefined;
      }
    | undefined;
}

/** The logical lines that have rows in the viewport (`rows` tall), wrapped rows joined. */
export function screenLines(buf: HintBuffer, rows: number): ScreenLine[] {
  const lines: ScreenLine[] = [];
  let y = buf.viewportY;
  // A line wrapped from above the viewport starts there.
  while (y > 0 && buf.getLine(y)?.isWrapped) y--;
  const end = buf.viewportY + rows;
  let cur: ScreenLine | null = null;
  for (; y < end || (y >= end && buf.getLine(y)?.isWrapped); y++) {
    const line = buf.getLine(y);
    if (!line) break;
    if (!line.isWrapped || !cur) {
      if (cur) lines.push(cur);
      cur = { text: '', positions: [] };
    }
    for (let x = 0; x < line.length; x++) {
      const cell = line.getCell(x);
      if (!cell || cell.getWidth() === 0) continue;
      const chars = cell.getChars() || ' ';
      // One position per UTF-16 unit, as string indexes count them.
      for (const unit of chars.split('')) {
        cur.text += unit;
        cur.positions.push({ row: y - buf.viewportY, col: x });
      }
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

/** The hints for what the viewport shows: one label per distinct text. */
export function hintsFor(lines: ScreenLine[], rows: number): Hint[] {
  const found: { m: Match; row: number; col: number }[] = [];
  for (const line of lines) {
    for (const m of findMatches(line.text)) {
      const p = line.positions[m.start];
      if (p && p.row >= 0 && p.row < rows) found.push({ m, row: p.row, col: p.col });
    }
  }
  return labelHints(found);
}

/** Labels for matches (on screen or elsewhere): one per distinct text. */
export function labelHints(
  found: { m: Match; row: number; col: number; box?: Hint['box'] }[],
): Hint[] {
  const distinct = [...new Set(found.map((f) => f.m.text))];
  const labels = makeLabels(distinct.length);
  const byText = new Map(distinct.map((text, i) => [text, labels[i] ?? '']));
  return found.map(({ m, row, col, box }) => ({
    label: byText.get(m.text) ?? '',
    kind: m.kind,
    text: m.text,
    row,
    col,
    ...(box ? { box } : {}),
  }));
}
