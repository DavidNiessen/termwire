// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Output highlighting: colours words like ERROR / WARN / INFO, IP and MAC addresses, dates,
 * UUIDs, hashes and HTTP status codes in newly written lines, plus the user's own rules, using
 * xterm decorations (the output stream itself is never modified). Text a program coloured itself
 * keeps its colours: only the user's own rules colour it.
 *
 * The built-in rules are drawn in the ANSI colours of the terminal's colour scheme (errors in its
 * red, warnings in its yellow, …), so they look at home in every scheme, light or dark, and follow
 * it when it changes (see `recolourHighlights`). The user's own rules keep the colour they chose.
 */
import type { IBuffer, IDecoration, IMarker, ITheme, Terminal } from '@xterm/xterm';

import { palette } from './blockView/snapshot';
import { solidColor } from './inputHighlight';
import type { HighlightRule } from './settings';

/** The 16 ANSI colours of a colour scheme, in palette order. */
export const ANSI_COLOURS = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite',
] as const satisfies readonly (keyof ITheme)[];

/** One of the colour scheme's ANSI colours, by name. */
export type AnsiColour = (typeof ANSI_COLOURS)[number];

/**
 * The colour a rule draws its matches in: one of the colour scheme's ANSI colours (the built-in
 * rules), or an explicit `#rrggbb` (the user's own rules).
 */
export type HighlightColour = AnsiColour | `#${string}`;

export interface Rule {
  re: RegExp;
  color: HighlightColour;
}

/** Whether `c` names a colour of the scheme (rather than being one). */
export function isAnsiColour(c: string): c is AnsiColour {
  return (ANSI_COLOURS as readonly string[]).includes(c);
}

/** xterm's own ANSI colours, for a scheme that leaves one out. */
const XTERM_ANSI = palette({}).slice(0, ANSI_COLOURS.length);

/**
 * The `#rrggbb` colour `c` is drawn in with colour scheme `scheme` (the terminal's colours, see
 * `themeColors`): an ANSI colour is the scheme's, or xterm's own when the scheme has none.
 */
export function resolveHighlightColour(c: HighlightColour, scheme: ITheme): string {
  if (!isAnsiColour(c)) return c;
  return solidColor(scheme[c]) ?? XTERM_ANSI[ANSI_COLOURS.indexOf(c)] ?? '#888888';
}

/**
 * The built-in rules, from the most general to the most specific: where matches overlap, the
 * later rule wins (a UUID is not a hash, a MAC address is not an IPv6 one).
 */
export const DEFAULT_RULES: Rule[] = [
  {
    re: /\b(error|err|fatal|failed|failure|critical|panic|denied|refused|exception)\b/gi,
    color: 'red',
  },
  { re: /\b(warn|warning|deprecated|timeout|timed out)\b/gi, color: 'yellow' },
  {
    re: /\b(info|notice|ok|success|succeeded|done|passed|active \(running\))\b/gi,
    color: 'green',
  },
  { re: /\b(debug|trace|verbose)\b/gi, color: 'brightBlack' },
  // Commit hashes and digests (with at least one letter and one digit).
  { re: /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,64}\b/g, color: 'brightMagenta' },
  { re: /\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}\b/gi, color: 'blue' },
  { re: /\b(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?(?::\d+)?\b/g, color: 'blue' },
  { re: /\b(?:[0-9a-f]{2}:){5}[0-9a-f]{2}\b/gi, color: 'cyan' },
  { re: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, color: 'cyan' },
  // ISO dates and times.
  {
    re: /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?\b/g,
    color: 'magenta',
  },
  // HTTP status codes after a protocol or "status".
  { re: /(?<=\bHTTP\/[\d.]+\s|\bstatus[=: ]\s?)[45]\d\d\b/gi, color: 'red' },
  { re: /(?<=\bHTTP\/[\d.]+\s|\bstatus[=: ]\s?)[23]\d\d\b/gi, color: 'green' },
];

/** Compiles the user's rules, skipping invalid ones. */
export function compileRules(rules: HighlightRule[]): Rule[] {
  const out: Rule[] = [];
  for (const r of rules) {
    if (!r.pattern || !isHexColour(r.color)) continue;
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

/** Whether `c` is an explicit `#rrggbb` colour (the only kind the user's rules take). */
function isHexColour(c: string): c is `#${string}` {
  return /^#[0-9a-f]{6}$/i.test(c);
}

/** Whether `pattern` is a usable regular expression. */
export function isValidPattern(pattern: string): boolean {
  try {
    return pattern !== '' && !new RegExp(pattern).test('');
  } catch {
    return false;
  }
}

/** A match drawn in the terminal, kept to be drawn again in another colour scheme. */
interface Drawn {
  deco: IDecoration;
  x: number;
  width: number;
  color: HighlightColour;
  /** The colour it is drawn in now. */
  fg: string;
}

/** A row with matches: one marker for all of them. */
interface Row {
  marker: IMarker;
  drawn: Drawn[];
}

/**
 * What is coloured in a terminal: the rows from `lo` up to (not including) `hi` were looked at,
 * and `rows` (top to bottom) are those of them with matches. Each marker costs xterm work for
 * every line the scrollback drops, so only the rows near the viewport are kept (see
 * {@link KEEP_SCREENS}); rows scrolled back to are coloured once they are shown.
 */
interface Coloured {
  lo: IMarker;
  hi: IMarker;
  rows: Row[];
}

/** By buffer: the normal buffer's stay while a program uses the alternate one. */
const coloured = new WeakMap<IBuffer, Coloured>();
/** Screens above (and below) the viewport whose rows stay coloured. */
const KEEP_SCREENS = 2;
/** Matches decorated per line at most (very busy lines are left alone). */
const MAX_PER_LINE = 40;

/** A match to colour: its first column, its width in columns, and the colour. */
export interface LineMatch {
  x: number;
  width: number;
  color: HighlightColour;
}

// Per UTF-16 unit of the line being matched: its cell's column and width, and whether the
// program coloured it. Reused from line to line.
let unitCol = new Int32Array(512);
let unitWidth = new Uint8Array(512);
let unitColoured = new Uint8Array(512);

function ensureUnits(n: number): void {
  if (n <= unitCol.length) return;
  const size = Math.max(n, unitCol.length * 2);
  unitCol = new Int32Array(size);
  unitWidth = new Uint8Array(size);
  unitColoured = new Uint8Array(size);
}

/** The built-in rules, the most specific first (where matches overlap, it wins). */
const DEFAULTS_FIRST = [...DEFAULT_RULES].reverse().map((rule) => ({ rule, own: false }));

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
  let units = 0;
  // A cell holds at most a couple of UTF-16 units (more for combining marks).
  ensureUnits(line.length * 2);
  for (let x = 0; x < line.length; x++) {
    line.getCell(x, cell);
    const width = cell.getWidth();
    // The second cell of a wide character.
    if (width === 0) continue;
    const chars = cell.getChars() || ' ';
    // One entry for each UTF-16 unit, as the matches count them.
    const n = chars.length;
    ensureUnits(units + n);
    const own = cell.isFgDefault() ? 0 : 1;
    for (let k = 0; k < n; k++, units++) {
      unitCol[units] = x;
      unitWidth[units] = width;
      unitColoured[units] = own;
    }
    text += chars;
  }
  text = text.trimEnd();
  if (text.length === 0 || text.length > 2000) return [];
  const rules =
    extra.length === 0
      ? DEFAULTS_FIRST
      : [...extra.map((rule) => ({ rule, own: true })).reverse(), ...DEFAULTS_FIRST];
  const taken: [number, number][] = [];
  const out: LineMatch[] = [];
  const programColoured = (from: number, to: number) => {
    for (let i = from; i < to; i++) if (unitColoured[i]) return true;
    return false;
  };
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
      if (!own && programColoured(from, to)) continue;
      taken.push([from, to]);
      const x = unitCol[from] ?? 0;
      const last = to - 1;
      out.push({ x, width: (unitCol[last] ?? x) + (unitWidth[last] ?? 1) - x, color: rule.color });
    }
  }
  return out;
}

export interface HighlightOptions {
  /** The colour scheme the built-in rules take their colours from (see `themeColors`). */
  scheme: ITheme;
  /** The user's own rules (see `compileRules`). */
  rules?: Rule[];
  /** Rows to leave alone (see `highlightKeywords`). */
  isPromptRow?: (row: number) => boolean;
}

/**
 * Colours the rows near the viewport that are not coloured yet, and drops the colours of rows
 * far from it. Cheap enough to call after every write (once xterm has parsed it) and every
 * scroll: each row is looked at once while it stays near. The row the cursor is in is left for
 * later (it may still be written to), as are rows for which `isPromptRow` holds: prompts and
 * command lines are not output, and the command-line highlighter colours those.
 */
export function highlightKeywords(
  term: Terminal,
  { scheme, rules = [], isPromptRow = () => false }: HighlightOptions,
): void {
  const buf = term.buffer.active;
  const cursor = buf.baseY + buf.cursorY;
  const margin = KEEP_SCREENS * term.rows;
  const from = Math.max(0, buf.viewportY - margin);
  const to = Math.min(cursor, buf.viewportY + term.rows + margin);
  const was = coloured.get(buf);
  // What was looked at, unless the scrollback dropped all of it.
  const lo = was && !was.lo.isDisposed ? was.lo.line : 0;
  const hi = was && !was.hi.isDisposed ? was.hi.line : -1;
  const overlaps = was !== undefined && hi > lo && hi > from && lo < to;
  const kept: Row[] = [];
  for (const row of was?.rows ?? []) {
    const line = row.marker.line;
    if (overlaps && !row.marker.isDisposed && line >= from && line < to) kept.push(row);
    else dropRow(row);
  }
  const scan = (start: number, end: number): Row[] => {
    const out: Row[] = [];
    for (let y = start; y < end; y++) {
      if (buf.getLine(y)?.isWrapped || isPromptRow(y)) continue;
      const matches = lineMatches(term, y, rules);
      if (matches.length === 0) continue;
      const marker = term.registerMarker(y - cursor);
      const drawn: Drawn[] = [];
      for (const { x, width, color } of matches) {
        const fg = resolveHighlightColour(color, scheme);
        const deco = term.registerDecoration({ marker, x, width, foregroundColor: fg });
        if (deco) drawn.push({ deco, x, width, color, fg });
      }
      if (drawn.length > 0) out.push({ marker, drawn });
      else marker.dispose();
    }
    return out;
  };
  const rows = overlaps
    ? [...scan(from, Math.min(lo, to)), ...kept, ...scan(Math.max(hi, from), to)]
    : scan(from, to);
  was?.lo.dispose();
  was?.hi.dispose();
  coloured.set(buf, {
    lo: term.registerMarker(from - cursor),
    hi: term.registerMarker(Math.max(from, to) - cursor),
    rows,
  });
}

function dropRow(row: Row): void {
  for (const d of row.drawn) d.deco.dispose();
  row.marker.dispose();
}

/**
 * Draws the matches already coloured in colour scheme `scheme`, after it changed: the built-in
 * rules' colours are the scheme's. Matches in an explicit colour (the user's rules) stay as they
 * are. Decoration colours are fixed once registered, so a match whose colour changed is drawn
 * by a new decoration on the same marker.
 */
export function recolourHighlights(term: Terminal, scheme: ITheme): void {
  for (const buf of [term.buffer.normal, term.buffer.alternate]) {
    const state = coloured.get(buf);
    if (state) recolour(term, state, scheme);
  }
}

function recolour(term: Terminal, state: Coloured, scheme: ITheme): void {
  const rows: Row[] = [];
  for (const row of state.rows) {
    // Its line left the scrollback (which disposed its decorations with the marker).
    if (row.marker.isDisposed) continue;
    const { marker } = row;
    const drawn: Drawn[] = [];
    for (const d of row.drawn) {
      const fg = resolveHighlightColour(d.color, scheme);
      if (fg === d.fg) {
        drawn.push(d);
        continue;
      }
      d.deco.dispose();
      const deco = term.registerDecoration({ marker, x: d.x, width: d.width, foregroundColor: fg });
      if (deco) drawn.push({ ...d, deco, fg });
    }
    if (drawn.length > 0) rows.push({ marker, drawn });
    else marker.dispose();
  }
  state.rows = rows;
}
