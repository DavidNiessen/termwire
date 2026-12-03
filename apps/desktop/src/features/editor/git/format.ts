// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Pure helpers for blame and file history: how long ago a change was ("3 days ago"), the
 * text shown after the current line, and which line of the saved file a line of an edited
 * document was.
 */
import type { LineChange } from './lineDiff';

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 86_400],
  ['month', 30 * 86_400],
  ['week', 7 * 86_400],
  ['day', 86_400],
  ['hour', 3_600],
  ['minute', 60],
];

/** `time` (seconds since 1970) relative to `now` (milliseconds), e.g. "3 days ago". */
export function relativeTime(time: number, now: number, locale: string): string {
  const fmt = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const ago = Math.max(0, Math.round(now / 1000 - time));
  for (const [unit, secs] of UNITS) {
    if (ago >= secs) return fmt.format(-Math.floor(ago / secs), unit);
  }
  return fmt.format(0, 'minute');
}

/** The first characters of a commit hash, as git abbreviates it. */
export function shortHash(commit: string): string {
  return commit.slice(0, 7);
}

/** What a blamed line shows: "Ada Lovelace, 3 days ago • Fix the parser". */
export function blameLabel(
  b: { author: string; time: number; summary: string; uncommitted: boolean },
  now: number,
  locale: string,
  uncommitted: string,
): string {
  if (b.uncommitted) return uncommitted;
  // Short: a note beside the code, not a second line of text.
  const summary = b.summary.length > 40 ? `${b.summary.slice(0, 39).trimEnd()}…` : b.summary;
  return `${b.author}, ${relativeTime(b.time, now, locale)} • ${summary}`;
}

/**
 * The line (0-based) of the original text that line `line` (0-based) of the changed text is,
 * given the `changes` between them; `null` when the line was added or changed.
 */
export function mapLine(changes: LineChange[], line: number): number | null {
  let offset = 0;
  for (const c of changes) {
    if (line < c.modStart) break;
    if (line < c.modEnd) return null;
    offset += c.origEnd - c.origStart - (c.modEnd - c.modStart);
  }
  return line + offset;
}
