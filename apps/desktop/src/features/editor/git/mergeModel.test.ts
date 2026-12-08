// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { initialResult, merge3 } from './merge3';
import {
  accept,
  acceptSimple,
  alignMerge,
  ignore,
  initialStates,
  isResolved,
  linesOfChange,
  nextConflict,
  pendingCount,
  rangesAfterEdit,
  rangesAfterLines,
  revert,
  type MergeEdit,
  type MergeTexts,
} from './mergeModel';

const L = (s: string) => s.split(' ').filter(Boolean);

function setup(base: string, ours: string, theirs: string) {
  const texts: MergeTexts = { base: L(base), ours: L(ours), theirs: L(theirs) };
  const m = merge3(texts.base, texts.ours, texts.theirs);
  const r = initialResult(m, texts.base, texts.ours, texts.theirs);
  return {
    texts,
    chunks: m.chunks,
    result: r.lines,
    ranges: r.ranges,
    states: initialStates(m.chunks),
  };
}

const applyEdit = (lines: string[], e: MergeEdit) => [
  ...lines.slice(0, e.start),
  ...e.lines,
  ...lines.slice(e.end),
];

describe('merge decisions', () => {
  it('starts with clean changes applied and conflicts open', () => {
    const s = setup('a b c d', 'A b c d', 'a b C d');
    expect(s.states).toEqual([
      { ours: 'applied', theirs: 'unchanged' },
      { ours: 'unchanged', theirs: 'applied' },
    ]);
    const c = setup('a b c', 'a X c', 'a Y c');
    expect(c.states).toEqual([{ ours: 'pending', theirs: 'pending' }]);
    expect(pendingCount(c.states)).toBe(1);
  });

  it('takes one side in place, the other after it, and resolves when both are decided', () => {
    const s = setup('a b c', 'a X c', 'a Y Z c');
    const [chunk, state, range] = [s.chunks[0]!, s.states[0]!, s.ranges[0]!];
    const first = accept(s.texts, chunk, state, range, 'theirs');
    expect(first?.edit).toEqual({ start: 1, end: 2, lines: ['Y', 'Z'] });
    let result = applyEdit(s.result, first!.edit);
    let ranges = rangesAfterEdit(s.ranges, 0, first!.edit);
    expect(result).toEqual(['a', 'Y', 'Z', 'c']);
    expect(ranges).toEqual([{ start: 1, end: 3 }]);
    expect(isResolved(first!.state)).toBe(false);

    const second = accept(s.texts, chunk, first!.state, ranges[0]!, 'ours');
    expect(second?.edit).toEqual({ start: 3, end: 3, lines: ['X'] });
    result = applyEdit(result, second!.edit);
    ranges = rangesAfterEdit(ranges, 0, second!.edit);
    expect(result).toEqual(['a', 'Y', 'Z', 'X', 'c']);
    expect(ranges).toEqual([{ start: 1, end: 4 }]);
    expect(isResolved(second!.state)).toBe(true);
    // Taken already: nothing more to do.
    expect(accept(s.texts, chunk, second!.state, ranges[0]!, 'ours')).toBeNull();
  });

  it('ignores a side, leaving the result as it is', () => {
    const s = setup('a b c', 'a X c', 'a Y c');
    const once = ignore(s.states[0]!, 'ours');
    expect(once).toEqual({ ours: 'ignored', theirs: 'pending' });
    const both = ignore(once!, 'theirs');
    expect(both && isResolved(both)).toBe(true);
    expect(ignore(both!, 'theirs')).toBeNull();
  });

  it('reverts a change that merged on its own to the base', () => {
    const s = setup('a b c', 'a B c', 'a b c');
    const step = revert(s.texts, s.chunks[0]!, s.states[0]!, s.ranges[0]!, 'ours');
    expect(step?.edit).toEqual({ start: 1, end: 2, lines: ['b'] });
    expect(step?.state).toEqual({ ours: 'ignored', theirs: 'unchanged' });
    // Only the side that changed, and conflicts never.
    expect(revert(s.texts, s.chunks[0]!, s.states[0]!, s.ranges[0]!, 'theirs')).toBeNull();
    const c = setup('a b c', 'a X c', 'a Y c');
    expect(revert(c.texts, c.chunks[0]!, c.states[0]!, c.ranges[0]!, 'ours')).toBeNull();
  });

  it('resolves a simple conflict with both changes', () => {
    const s = setup('a b c d', 'a B c d', 'a b C d');
    expect(s.chunks.map((c) => c.kind)).toEqual(['conflict']);
    const step = acceptSimple(s.chunks[0]!, s.states[0]!, s.ranges[0]!);
    expect(applyEdit(s.result, step!.edit)).toEqual(['a', 'B', 'C', 'd']);
    expect(step?.state).toEqual({ ours: 'applied', theirs: 'applied' });
  });
});

describe('rangesAfterLines', () => {
  const ranges = [
    { start: 2, end: 4 },
    { start: 6, end: 6 },
  ];
  it('moves chunks after lines added or removed before them', () => {
    expect(rangesAfterLines(ranges, 0, 0, 2)).toEqual([
      { start: 4, end: 6 },
      { start: 8, end: 8 },
    ]);
    expect(rangesAfterLines(ranges, 0, 1, 0)).toEqual([
      { start: 1, end: 3 },
      { start: 5, end: 5 },
    ]);
  });

  it('grows and shrinks a chunk edited inside', () => {
    // Enter typed in its first line.
    expect(rangesAfterLines(ranges, 2, 3, 2)).toEqual([
      { start: 2, end: 5 },
      { start: 7, end: 7 },
    ]);
    // Its lines deleted.
    expect(rangesAfterLines(ranges, 2, 4, 0)).toEqual([
      { start: 2, end: 2 },
      { start: 4, end: 4 },
    ]);
  });

  it('leaves chunks before an edit alone, and takes one along across its border', () => {
    expect(rangesAfterLines(ranges, 4, 5, 3)[0]).toEqual({ start: 2, end: 4 });
    // A line before the chunk joined with its first line.
    expect(rangesAfterLines(ranges, 1, 3, 1)).toEqual([
      { start: 1, end: 3 },
      { start: 5, end: 5 },
    ]);
  });

  it('never lets chunks overlap', () => {
    const out = rangesAfterLines(ranges, 1, 7, 1);
    for (let i = 1; i < out.length; i++)
      expect(out[i]!.start).toBeGreaterThanOrEqual(out[i - 1]!.end);
  });
});

describe('alignMerge', () => {
  it('pads each stretch to its tallest version', () => {
    // Ours replaces b with three lines, theirs deletes d.
    const s = setup('a b c d e', 'a X Y Z c d e', 'a b c e');
    const layout = alignMerge(s.chunks, s.ranges, [
      s.texts.ours.length,
      s.result.length,
      s.texts.theirs.length,
    ]);
    expect(layout.tops).toEqual([1, 5]);
    expect(layout.heights).toEqual([3, 1]);
    // Theirs: b is one line against three; the deleted d leaves a line of padding.
    expect(layout.pads[2]).toEqual([
      { after: 2, lines: 2, chunk: 0 },
      { after: 3, lines: 1, chunk: 1 },
    ]);
    // The result took ours' lines and the deletion.
    expect(layout.pads[1]).toEqual([{ after: 5, lines: 1, chunk: 1 }]);
    expect(layout.pads[0]).toEqual([]);
  });

  it('pads the stretches between chunks the result changed by hand', () => {
    const s = setup('a b c', 'a B c', 'a b c');
    const ranges = rangesAfterLines(s.ranges, 2, 2, 2);
    const layout = alignMerge(s.chunks, ranges, [3, 5, 3]);
    expect(layout.pads[0]).toEqual([{ after: 3, lines: 2, chunk: null }]);
    expect(layout.pads[2]).toEqual([{ after: 3, lines: 2, chunk: null }]);
  });
});

describe('nextConflict', () => {
  const ranges = [
    { start: 1, end: 2 },
    { start: 5, end: 6 },
    { start: 9, end: 9 },
  ];
  const open = { ours: 'pending', theirs: 'pending' } as const;
  const done = { ours: 'applied', theirs: 'ignored' } as const;
  it('goes to the next or previous open conflict, around the ends', () => {
    const states = [open, done, open];
    expect(nextConflict(ranges, states, 0, 1)).toBe(0);
    expect(nextConflict(ranges, states, 1, 1)).toBe(2);
    expect(nextConflict(ranges, states, 9, 1)).toBe(0);
    expect(nextConflict(ranges, states, 9, -1)).toBe(0);
    expect(nextConflict(ranges, states, 1, -1)).toBe(2);
    expect(nextConflict(ranges, [done, done, done], 0, 1)).toBeNull();
  });
});

describe('linesOfChange', () => {
  const at = (l1: number, c1: number, l2: number, c2: number, text: string) =>
    linesOfChange({
      range: { startLineNumber: l1, startColumn: c1, endLineNumber: l2, endColumn: c2 },
      text,
    });
  it('reads whole lines removed or inserted', () => {
    expect(at(3, 1, 5, 1, '')).toEqual({ a: 2, b: 4, n: 0 });
    expect(at(3, 1, 3, 1, 'x\ny\n')).toEqual({ a: 2, b: 2, n: 2 });
  });
  it('reads typing as a change of the lines it touched', () => {
    expect(at(3, 4, 3, 4, 'x')).toEqual({ a: 2, b: 3, n: 1 });
    expect(at(3, 4, 3, 4, '\n')).toEqual({ a: 2, b: 3, n: 2 });
    expect(at(2, 9, 3, 1, '')).toEqual({ a: 1, b: 3, n: 1 });
  });
});
