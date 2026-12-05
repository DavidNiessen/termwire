// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Output highlighting: colours words like ERROR / WARN / INFO, IP and MAC addresses, dates,
 * UUIDs, hashes and HTTP status codes in newly written lines, plus the user's own rules, using
 * xterm decorations (the output stream itself is never modified). Text a program coloured itself
 * keeps its colours: only the user's own rules colour it.
 */
import type { IDecoration, Terminal } from '@xterm/xterm';

import type { HighlightRule } from './settings';

export interface Rule {
  re: RegExp;
  color: string;
}

/**
 * The built-in rules, from the most general to the most specific: where matches overlap, the
 * later rule wins (a UUID is not a hash, a MAC address is not an IPv6 one).
 */
export const DEFAULT_RULES: Rule[] = [
  {
    re: /\b(error|err|fatal|failed|failure|critical|panic|denied|refused|exception)\b/gi,
    color: '#f2687a',
  },
  { re: /\b(warn|warning|deprecated|timeout|timed out)\b/gi, color: '#f4c15c' },
  {
    re: /\b(info|notice|ok|success|succeeded|done|passed|active \(running\))\b/gi,
    color: '#5fd69b',
  },
  { re: /\b(debug|trace|verbose)\b/gi, color: '#8a8aa3' },
  // Commit hashes and digests (with at least one letter and one digit).
  { re: /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,64}\b/g, color: '#f0a8e6' },
  { re: /\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}\b/gi, color: '#6f9cff' },
  { re: /\b(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?(?::\d+)?\b/g, color: '#6f9cff' },
  { re: /\b(?:[0-9a-f]{2}:){5}[0-9a-f]{2}\b/gi, color: '#5fd6e3' },
  { re: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, color: '#5fd6e3' },
  // ISO dates and times.
  {
    re: /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?\b/g,
    color: '#b9a3ff',
  },
  // HTTP status codes after a protocol or "status".
  { re: /(?<=\bHTTP\/[\d.]+\s|\bstatus[=: ]\s?)[45]\d\d\b/gi, color: '#f2687a' },
  { re: /(?<=\bHTTP\/[\d.]+\s|\bstatus[=: ]\s?)[23]\d\d\b/gi, color: '#5fd69b' },
];

/** Compiles the user's rules, skipping invalid ones. */
export function compileRules(rules: HighlightRule[]): Rule[] {
  const out: Rule[] = [];
  for (const r of rules) {
    if (!r.pattern || !/^#[0-9a-f]{6}$/i.test(r.color)) continue;
    try {
      const re = new RegExp(r.pattern, r.caseSensitive ? 'g' : 'gi');
      // A pattern that matches the empty string would never advance.
      if (re.test('')) continue;
      out.push({ re, color: r.color });
    } catch {
      // Invalid: shown as such in Settings.
    }
  }
  return out;
}

/** Whether `pattern` is a usable regular expression. */
export function isValidPattern(pattern: string): boolean {
  try {
    return pattern !== '' && !new RegExp(pattern).test('');
  } catch {
    return false;
  }
}

const scanned = new WeakMap<Terminal, number>();
const live = new WeakMap<Terminal, IDecoration[]>();
const MAX_DECORATIONS = 2000;
/** Matches decorated per line at most (very busy lines are left alone). */
const MAX_PER_LINE = 40;

/** A match to colour: its first column, its width in columns, and the colour. */
export interface LineMatch {
  x: number;
  width: number;
  color: string;
}

/**
 * What the rules colour in row `y` of the buffer. The built-in rules leave text the program
 * coloured itself as it is (a link a dev server writes in cyan stays cyan); the user's own rules
 * (`extra`) colour it all the same, and win where matches overlap.
 */
export function lineMatches(term: Terminal, y: number, extra: Rule[] = []): LineMatch[] {
  const buf = term.buffer.active;
  const line = buf.getLine(y);
  if (!line) return [];
  // The text, with the column, width and colouring of the cell each character is in.
  const cell = buf.getNullCell();
  let text = '';
  const cols: number[] = [];
  const widths: number[] = [];
  const coloured: boolean[] = [];
  for (let x = 0; x < line.length; x++) {
    line.getCell(x, cell);
    const width = cell.getWidth();
    // The second cell of a wide character.
    if (width === 0) continue;
    const chars = cell.getChars() || ' ';
    // One entry for each UTF-16 unit, as the matches count them.
    const n = chars.length;
    cols.push(...Array<number>(n).fill(x));
    widths.push(...Array<number>(n).fill(width));
    coloured.push(...Array<boolean>(n).fill(!cell.isFgDefault()));
    text += chars;
  }
  text = text.trimEnd();
  if (text.length === 0 || text.length > 2000) return [];
  const rules = [
    ...extra.map((rule) => ({ rule, own: true })).reverse(),
    ...[...DEFAULT_RULES].reverse().map((rule) => ({ rule, own: false })),
  ];
  const taken: [number, number][] = [];
  const out: LineMatch[] = [];
  for (const { rule, own } of rules) {
    rule.re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.re.exec(text)) !== null && out.length < MAX_PER_LINE) {
      if (m[0].length === 0) {
        rule.re.lastIndex++;
        continue;
      }
      const from = m.index;
      const to = from + m[0].length;
      if (taken.some(([a, b]) => from < b && to > a)) continue;
      if (!own && coloured.slice(from, to).some(Boolean)) continue;
      taken.push([from, to]);
      const x = cols[from] ?? 0;
      const last = to - 1;
      out.push({ x, width: (cols[last] ?? x) + (widths[last] ?? 1) - x, color: rule.color });
    }
  }
  return out;
}

/**
 * Decorates lines written since the last call. Cheap enough to call after every write (once
 * xterm has parsed it). Rows for which `isPromptRow` holds are left alone: prompts and command
 * lines are not output, and the command-line highlighter colours those.
 */
export function highlightKeywords(
  term: Terminal,
  extra: Rule[] = [],
  isPromptRow: (row: number) => boolean = () => false,
): void {
  const buf = term.buffer.active;
  const end = buf.baseY + buf.cursorY;
  const start = Math.max(scanned.get(term) ?? 0, end - term.rows);
  scanned.set(term, end);
  const decorations = live.get(term) ?? [];
  for (let y = start; y < end; y++) {
    if (buf.getLine(y)?.isWrapped || isPromptRow(y)) continue;
    for (const { x, width, color } of lineMatches(term, y, extra)) {
      const marker = term.registerMarker(y - (buf.baseY + buf.cursorY));
      const deco = term.registerDecoration({ marker, x, width, foregroundColor: color });
      if (deco) decorations.push(deco);
      else marker.dispose();
    }
  }
  while (decorations.length > MAX_DECORATIONS) {
    const d = decorations.shift();
    d?.dispose();
    d?.marker.dispose();
  }
  live.set(term, decorations);
}
