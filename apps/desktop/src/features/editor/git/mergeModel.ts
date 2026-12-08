// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * What the merge editor does with the chunks of a three-way merge (merge3.ts), without the
 * editor: taking a side (or both, one after the other), ignoring one, putting back the base of
 * a change that merged on its own, following the chunks through edits of the result, and
 * lining the three versions up (the padding each needs so a chunk starts at the same height in
 * all of them).
 */
import type { LineRange, MergeChunk } from './merge3';

/**
 * The scheme of the merge editor's models. They keep the file's name (its language features
 * need it), and are checked out of their project: their markers are not problems.
 */
export const MERGE_SCHEME = 'twmerge';

/** `ours` is the left version (yours), `theirs` the right one. */
export type MergeSide = 'ours' | 'theirs';

/**
 * Where a side's change in a chunk stands: still to decide, applied to the result, ignored,
 * or nothing to apply (that side kept the base's lines).
 */
export type SideState = 'pending' | 'applied' | 'ignored' | 'unchanged';

export interface ChunkState {
  ours: SideState;
  theirs: SideState;
}

/** The three versions' lines. */
export interface MergeTexts {
  base: string[];
  ours: string[];
  theirs: string[];
}

/** Result lines `start..end` replaced with `lines`. */
export interface MergeEdit {
  start: number;
  end: number;
  lines: string[];
}

/** A change to make to the result, and the chunk's state once it is made. */
export interface MergeStep {
  edit: MergeEdit;
  state: ChunkState;
}

const other = (side: MergeSide): MergeSide => (side === 'ours' ? 'theirs' : 'ours');

/** How the chunks start: changes that merged cleanly applied, conflicts to decide. */
export function initialStates(chunks: readonly MergeChunk[]): ChunkState[] {
  return chunks.map((c) => {
    switch (c.kind) {
      case 'ours':
        return { ours: 'applied', theirs: 'unchanged' };
      case 'theirs':
        return { ours: 'unchanged', theirs: 'applied' };
      case 'both':
        return { ours: 'applied', theirs: 'applied' };
      case 'conflict':
        return { ours: 'pending', theirs: 'pending' };
    }
  });
}

/** Whether nothing is left to decide in a chunk. */
export const isResolved = (s: ChunkState) => s.ours !== 'pending' && s.theirs !== 'pending';

/** How many conflicts are left to decide. */
export function pendingCount(states: readonly ChunkState[]): number {
  return states.filter((s) => !isResolved(s)).length;
}

/** The lines `side` has in `chunk`. */
export function sideLines(texts: MergeTexts, chunk: MergeChunk, side: MergeSide): string[] {
  const r = chunk[side];
  return texts[side].slice(r.start, r.end);
}

/**
 * Takes `side`'s lines of a conflict into the result (» or «): in place of what is there, or,
 * when the other side was taken already, after it.
 */
export function accept(
  texts: MergeTexts,
  chunk: MergeChunk,
  state: ChunkState,
  range: LineRange,
  side: MergeSide,
): MergeStep | null {
  if (state[side] !== 'pending') return null;
  const lines = sideLines(texts, chunk, side);
  const edit =
    state[other(side)] === 'applied'
      ? { start: range.end, end: range.end, lines }
      : { start: range.start, end: range.end, lines };
  return { edit, state: { ...state, [side]: 'applied' } };
}

/** Ignores `side`'s change in a conflict (✕): the result keeps what it has there. */
export function ignore(state: ChunkState, side: MergeSide): ChunkState | null {
  return state[side] === 'pending' ? { ...state, [side]: 'ignored' } : null;
}

/** Whether `side`'s change merged on its own and can be reverted (its ✕). */
export const canRevert = (chunk: MergeChunk, state: ChunkState, side: MergeSide) =>
  chunk.kind === side && state[side] === 'applied';

/** Puts the base's lines back where `side`'s change merged on its own. */
export function revert(
  texts: MergeTexts,
  chunk: MergeChunk,
  state: ChunkState,
  range: LineRange,
  side: MergeSide,
): MergeStep | null {
  if (!canRevert(chunk, state, side)) return null;
  return {
    edit: {
      start: range.start,
      end: range.end,
      lines: texts.base.slice(chunk.base.start, chunk.base.end),
    },
    state: { ...state, [side]: 'ignored' },
  };
}

/** Resolves a simple conflict (one whose changes only touch) by applying both. */
export function acceptSimple(
  chunk: MergeChunk,
  state: ChunkState,
  range: LineRange,
): MergeStep | null {
  if (!chunk.simple || state.ours !== 'pending' || state.theirs !== 'pending') return null;
  return {
    edit: { start: range.start, end: range.end, lines: chunk.simple },
    state: { ours: 'applied', theirs: 'applied' },
  };
}

/** Where the chunks are once `edit` (made in chunk `i`) replaced result lines. */
export function rangesAfterEdit(
  ranges: readonly LineRange[],
  i: number,
  edit: MergeEdit,
): LineRange[] {
  const delta = edit.lines.length - (edit.end - edit.start);
  return ranges.map((r, j) => {
    if (j < i) return r;
    if (j === i) return { start: r.start, end: r.end + delta };
    return { start: r.start + delta, end: r.end + delta };
  });
}

/**
 * Where the chunks are once lines `a..b` (0-based, `b` exclusive) of the result were edited
 * into `n` lines by hand. What is typed inside a chunk belongs to it; lines added or removed
 * before it move it; an edit across its border takes it along.
 */
export function rangesAfterLines(
  ranges: readonly LineRange[],
  a: number,
  b: number,
  n: number,
): LineRange[] {
  const delta = n - (b - a);
  let floor = 0;
  return ranges.map((r) => {
    let next: LineRange;
    if (b <= r.start) next = { start: r.start + delta, end: r.end + delta };
    else if (a >= r.end) next = r;
    else {
      const start = Math.min(r.start, a);
      const end = b >= r.end ? a + n : r.end + delta;
      next = { start, end: Math.max(start, end) };
    }
    // Chunks never overlap, whatever the edit was.
    const start = Math.max(next.start, floor);
    floor = Math.max(start, next.end);
    return { start, end: floor };
  });
}

/** Padding: `lines` empty lines after line `after` (1-based; 0: before the first line). */
export interface MergePad {
  after: number;
  lines: number;
  /** The chunk it pads, or `null` between chunks. */
  chunk: number | null;
}

/** How the three versions line up. */
export interface MergeLayout {
  /** The padding of each version (ours, result, theirs). */
  pads: [MergePad[], MergePad[], MergePad[]];
  /** Each chunk's top and height, in lines, once lined up (the same in all three). */
  tops: number[];
  heights: number[];
}

/**
 * Lines up ours, the result and theirs (`counts`: their lines): each stretch between chunks,
 * and each chunk, is padded to the height of its tallest version.
 */
export function alignMerge(
  chunks: readonly MergeChunk[],
  ranges: readonly LineRange[],
  counts: readonly [number, number, number],
): MergeLayout {
  const pads: MergeLayout['pads'] = [[], [], []];
  const tops: number[] = [];
  const heights: number[] = [];
  const rangeOf = (p: number, i: number): LineRange => {
    const c = chunks[i];
    const r = p === 0 ? c?.ours : p === 1 ? ranges[i] : c?.theirs;
    return r ?? { start: 0, end: 0 };
  };
  let ends = [0, 0, 0];
  let top = 0;
  /** Pads the stretch `from..to` of each version to the tallest. */
  const segment = (from: number[], to: number[], chunk: number | null) => {
    const h = to.map((t, p) => Math.max(0, t - (from[p] ?? 0)));
    const most = Math.max(...h);
    h.forEach((n, p) => {
      if (n < most) pads[p as 0 | 1 | 2].push({ after: to[p] ?? 0, lines: most - n, chunk });
    });
    return most;
  };
  for (let i = 0; i <= chunks.length; i++) {
    const starts = i < chunks.length ? [0, 1, 2].map((p) => rangeOf(p, i).start) : [...counts];
    top += segment(ends, starts, null);
    if (i === chunks.length) break;
    const chunkEnds = [0, 1, 2].map((p) => rangeOf(p, i).end);
    tops.push(top);
    const h = segment(starts, chunkEnds, i);
    heights.push(h);
    top += h;
    ends = chunkEnds;
  }
  return { pads, tops, heights };
}

/**
 * The conflict to go to from line `line` (0-based, of the result) in direction `dir`, among
 * those left to decide, around to the first (last) past the end; `null` when none is left.
 */
export function nextConflict(
  ranges: readonly LineRange[],
  states: readonly ChunkState[],
  line: number,
  dir: 1 | -1,
): number | null {
  const open = states.flatMap((s, i) => (isResolved(s) ? [] : [i]));
  if (open.length === 0) return null;
  const startOf = (i: number) => ranges[i]?.start ?? 0;
  if (dir === 1) return open.find((i) => startOf(i) > line) ?? open[0] ?? null;
  return [...open].reverse().find((i) => startOf(i) < line) ?? open[open.length - 1] ?? null;
}

/** A change of the result as Monaco reports it (1-based positions). */
export interface TextChange {
  range: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number };
  text: string;
}

/**
 * The lines a change replaced (`a..b`, 0-based, `b` exclusive) and how many it left there
 * (`n`): whole lines when it starts and ends at the start of a line with whole lines of text,
 * otherwise the lines it touched.
 */
export function linesOfChange(c: TextChange): { a: number; b: number; n: number } {
  const breaks = c.text.match(/\r\n|\r|\n/g)?.length ?? 0;
  const { startLineNumber: from, startColumn, endLineNumber: to, endColumn } = c.range;
  if (startColumn === 1 && endColumn === 1 && (c.text === '' || /[\r\n]$/.test(c.text))) {
    return { a: from - 1, b: to - 1, n: breaks };
  }
  return { a: from - 1, b: to, n: breaks + 1 };
}
