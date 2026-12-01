// SPDX-License-Identifier: GPL-3.0-or-later
/** Find in block rendering: matches in the cards' text, line by line. */
import type { CardMatch } from './BlockList';
import type { Card } from './controller';
import type { StyledLine } from './snapshot';

export interface SearchOptions {
  caseSensitive: boolean;
  regex: boolean;
  wholeWord: boolean;
}

/** At most this many matches are collected (and highlighted). */
export const MAX_MATCHES = 5000;

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The expression for `query`, or `null` when it is empty or not a valid expression. */
export function searchRegex(query: string, o: SearchOptions): RegExp | null {
  if (!query) return null;
  let source = o.regex ? query : escapeRegex(query);
  if (o.wholeWord) source = `\\b(?:${source})\\b`;
  try {
    return new RegExp(source, o.caseSensitive ? 'g' : 'gi');
  } catch {
    return null;
  }
}

const text = (l: StyledLine) => l.runs.map((r) => r.text).join('');

/** Matches of `query` in the cards, in order (header lines are numbered below zero). */
export function searchCards(cards: Card[], query: string, o: SearchOptions): CardMatch[] {
  const re = searchRegex(query, o);
  if (!re) return [];
  const out: CardMatch[] = [];
  const scan = (key: number, lines: StyledLine[], offset: number) => {
    lines.forEach((l, i) => {
      if (out.length >= MAX_MATCHES) return;
      re.lastIndex = 0;
      for (const m of text(l).matchAll(re)) {
        if (m[0].length === 0) continue;
        out.push({ key, line: offset + i, start: m.index, end: m.index + m[0].length });
        if (out.length >= MAX_MATCHES) return;
      }
    });
  };
  for (const c of cards) {
    scan(c.key, c.prompt, -c.prompt.length);
    scan(c.key, c.output, 0);
    if (out.length >= MAX_MATCHES) break;
  }
  return out;
}

/** A match in the live terminal: buffer row and columns. */
export interface RowMatch {
  row: number;
  start: number;
  end: number;
}

/** Matches of `query` in `rows` (the terminal's rows from buffer row `first`), in order. */
export function searchRows(
  rows: string[],
  first: number,
  query: string,
  o: SearchOptions,
): RowMatch[] {
  const re = searchRegex(query, o);
  if (!re) return [];
  const out: RowMatch[] = [];
  rows.forEach((text, i) => {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      if (m[0].length === 0 || out.length >= MAX_MATCHES) continue;
      out.push({ row: first + i, start: m.index, end: m.index + m[0].length });
    }
  });
  return out;
}
