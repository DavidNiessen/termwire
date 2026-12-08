// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A three-way line merge, for the merge editor: the changes ours and theirs made to the base
 * they both started from, grouped where they touch, as git groups them.
 *
 * Changes of one side that touch nothing of the other merge cleanly. Where both sides changed
 * the same lines, or lines next to each other, the group is a conflict, unless both made the
 * same change. A conflict whose changes only touch (no line changed by both) is "simple": both
 * can be applied, one after the other (what IntelliJ's "Resolve simple conflicts" does).
 */
import { diffLines, type LineChange } from './lineDiff';

/** Lines `start..end` (0-based, end exclusive). */
export interface LineRange {
  start: number;
  end: number;
}

/**
 * A group of changes, as lines of each version: the base's lines it replaces, and what ours
 * and theirs have there (the same lines as the base's on a side that did not change them).
 */
export interface MergeChunk {
  /** `ours`/`theirs`: only that side changed them; `both`: both made the same change. */
  kind: 'ours' | 'theirs' | 'both' | 'conflict';
  base: LineRange;
  ours: LineRange;
  theirs: LineRange;
  /** A conflict whose sides' changes only touch: the lines with both applied. */
  simple: string[] | null;
}

export interface Merge3 {
  chunks: MergeChunk[];
}

/** One side's change, in base lines, and which side made it. */
interface Side extends LineChange {
  side: 0 | 1;
}

/** How far a side's lines are from the base's after `changes` (lines added minus removed). */
const shift = (changes: readonly LineChange[]) =>
  changes.reduce((n, c) => n + (c.modEnd - c.modStart) - (c.origEnd - c.origStart), 0);

/** Whether two changes change the same base lines, or both insert at the same place. */
const overlap = (a: LineChange, b: LineChange) =>
  a.origStart === a.origEnd && b.origStart === b.origEnd
    ? a.origStart === b.origStart
    : a.origStart < b.origEnd && b.origStart < a.origEnd;

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((l, i) => l === b[i]);

/** Merges `ours` and `theirs` (lines), both changed from `base`. */
export function merge3(base: string[], ours: string[], theirs: string[]): Merge3 {
  const changes: [LineChange[], LineChange[]] = [diffLines(base, ours), diffLines(base, theirs)];
  const all: Side[] = [
    ...changes[0].map((c) => ({ ...c, side: 0 as const })),
    ...changes[1].map((c) => ({ ...c, side: 1 as const })),
  ].sort((a, b) => a.origStart - b.origStart || a.origEnd - b.origEnd);
  const sides = [ours, theirs] as const;
  /** How many of each side's changes come before the group being built. */
  const before = [0, 0];
  const chunks: MergeChunk[] = [];
  let i = 0;
  while (i < all.length) {
    const first = all[i];
    if (!first) break;
    const group: Side[] = [first];
    let end = first.origEnd;
    i++;
    for (let next = all[i]; next && next.origStart <= end; next = all[++i]) {
      group.push(next);
      end = Math.max(end, next.origEnd);
    }
    const start = group.reduce((n, c) => Math.min(n, c.origStart), first.origStart);
    // Each side's lines for base lines start..end.
    const ranges = ([0, 1] as const).map((s) => {
      const mine = group.filter((c) => c.side === s);
      const off = shift(changes[s].slice(0, before[s]));
      before[s] = (before[s] ?? 0) + mine.length;
      return { start: start + off, end: end + off + shift(mine), changed: mine.length > 0 };
    });
    const [o, t] = ranges as [(typeof ranges)[0], (typeof ranges)[0]];
    const lines = (s: 0 | 1, r: LineRange) => sides[s].slice(r.start, r.end);
    let kind: MergeChunk['kind'];
    if (!t.changed) kind = 'ours';
    else if (!o.changed) kind = 'theirs';
    else if (same(lines(0, o), lines(1, t))) kind = 'both';
    else kind = 'conflict';
    let simple: string[] | null = null;
    if (kind === 'conflict') {
      const mine = group.filter((c) => c.side === 0);
      const other = group.filter((c) => c.side === 1);
      if (!mine.some((a) => other.some((b) => overlap(a, b)))) {
        simple = applyBoth(base, start, end, group, sides);
      }
    }
    chunks.push({
      kind,
      base: { start, end },
      ours: { start: o.start, end: o.end },
      theirs: { start: t.start, end: t.end },
      simple,
    });
  }
  return { chunks };
}

/**
 * Two versions with no common base (both sides added the file): the lines they share, as the
 * base, and every place they differ as a conflict. Nothing merges on its own here: without a
 * base, lines only one side has may as well have been removed by the other.
 */
export function merge2(ours: string[], theirs: string[]): { base: string[]; merge: Merge3 } {
  const changes = diffLines(ours, theirs);
  const base: string[] = [];
  const chunks: MergeChunk[] = [];
  let at = 0;
  for (const c of changes) {
    base.push(...ours.slice(at, c.origStart));
    chunks.push({
      kind: 'conflict',
      base: { start: base.length, end: base.length },
      ours: { start: c.origStart, end: c.origEnd },
      theirs: { start: c.modStart, end: c.modEnd },
      simple: null,
    });
    at = c.origEnd;
  }
  base.push(...ours.slice(at));
  return { base, merge: { chunks } };
}

/** Base lines `start..end` with every change of `group` (none overlapping) applied. */
function applyBoth(
  base: readonly string[],
  start: number,
  end: number,
  group: readonly Side[],
  sides: readonly [readonly string[], readonly string[]],
): string[] {
  const out: string[] = [];
  let at = start;
  // In base order; at the same place, ours first.
  const sorted = [...group].sort((a, b) => a.origStart - b.origStart || a.side - b.side);
  for (const c of sorted) {
    out.push(...base.slice(at, c.origStart));
    out.push(...sides[c.side].slice(c.modStart, c.modEnd));
    at = Math.max(at, c.origEnd);
  }
  out.push(...base.slice(at, end));
  return out;
}

/**
 * The result to start from: the base with every change that merged cleanly applied, and the
 * base's lines where there is a conflict. Also where each chunk is in it.
 */
export function initialResult(
  m: Merge3,
  base: string[],
  ours: string[],
  theirs: string[],
): { lines: string[]; ranges: LineRange[] } {
  const lines: string[] = [];
  const ranges: LineRange[] = [];
  let at = 0;
  for (const c of m.chunks) {
    lines.push(...base.slice(at, c.base.start));
    const from = lines.length;
    if (c.kind === 'ours' || c.kind === 'both') lines.push(...ours.slice(c.ours.start, c.ours.end));
    else if (c.kind === 'theirs') lines.push(...theirs.slice(c.theirs.start, c.theirs.end));
    else lines.push(...base.slice(c.base.start, c.base.end));
    ranges.push({ start: from, end: lines.length });
    at = c.base.end;
  }
  lines.push(...base.slice(at));
  return { lines, ranges };
}

/** Lines of `text`, and the line ending it mostly uses (to join a result with). */
export function linesOf(text: string): { lines: string[]; eol: '\n' | '\r\n' } {
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const lf = (text.match(/\n/g) ?? []).length - crlf;
  return { lines: text.split(/\r\n|\r|\n/), eol: crlf > lf ? '\r\n' : '\n' };
}
