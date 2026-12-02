// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { diffLines, gutterMarks, splitLines, type LineChange } from './lineDiff';

/** Applies `changes` to `a`; must give `b`. */
function apply(a: string[], b: string[], changes: LineChange[]): string[] {
  const out: string[] = [];
  let i = 0;
  for (const c of changes) {
    out.push(...a.slice(i, c.origStart), ...b.slice(c.modStart, c.modEnd));
    i = c.origEnd;
  }
  return [...out, ...a.slice(i)];
}

/** Length of the longest common subsequence (the reference for minimal diffs). */
function lcs(a: string[], b: string[]): number {
  const row = new Array<number>(b.length + 1).fill(0);
  for (const x of a) {
    let diag = 0;
    for (let j = 1; j <= b.length; j++) {
      const up = row[j] ?? 0;
      row[j] = x === b[j - 1] ? diag + 1 : Math.max(up, row[j - 1] ?? 0);
      diag = up;
    }
  }
  return row[b.length] ?? 0;
}

const edits = (c: LineChange[]) =>
  c.reduce((n, x) => n + (x.origEnd - x.origStart) + (x.modEnd - x.modStart), 0);

describe('diffLines', () => {
  it('finds nothing in equal texts', () => {
    expect(diffLines(['a', 'b'], ['a', 'b'])).toEqual([]);
    expect(diffLines([], [])).toEqual([]);
  });

  it('reports added, removed and changed lines', () => {
    expect(diffLines(['a', 'c'], ['a', 'b', 'c'])).toEqual([
      { origStart: 1, origEnd: 1, modStart: 1, modEnd: 2 },
    ]);
    expect(diffLines(['a', 'b', 'c'], ['a', 'c'])).toEqual([
      { origStart: 1, origEnd: 2, modStart: 1, modEnd: 1 },
    ]);
    expect(diffLines(['a', 'b', 'c'], ['a', 'x', 'c'])).toEqual([
      { origStart: 1, origEnd: 2, modStart: 1, modEnd: 2 },
    ]);
    expect(diffLines(['a', 'b', 'c', 'd', 'e'], ['x', 'b', 'c', 'e', 'f'])).toEqual([
      { origStart: 0, origEnd: 1, modStart: 0, modEnd: 1 },
      { origStart: 3, origEnd: 4, modStart: 3, modEnd: 3 },
      { origStart: 5, origEnd: 5, modStart: 4, modEnd: 5 },
    ]);
  });

  it('is minimal and correct on random texts', () => {
    let seed = 42;
    const rnd = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) >>> 0;
      return (seed >>> 16) % n;
    };
    for (let t = 0; t < 400; t++) {
      const a = Array.from({ length: rnd(30) }, () => 'abcde'[rnd(5)] ?? 'a');
      const b = Array.from({ length: rnd(30) }, () => 'abcde'[rnd(5)] ?? 'a');
      const c = diffLines(a, b);
      expect(apply(a, b, c)).toEqual(b);
      expect(edits(c)).toBe(a.length + b.length - 2 * lcs(a, b));
    }
  });

  it('gives up on huge differences with one change', () => {
    const a = Array.from({ length: 300 }, (_, i) => `a${String(i)}`);
    const b = Array.from({ length: 300 }, (_, i) => `b${String(i)}`);
    expect(diffLines(['same', ...a, 'end'], ['same', ...b, 'end'], 50)).toEqual([
      { origStart: 1, origEnd: 301, modStart: 1, modEnd: 301 },
    ]);
  });

  it('splits lines like Monaco', () => {
    expect(splitLines('a\r\nb\nc\rd\n')).toEqual(['a', 'b', 'c', 'd', '']);
  });
});

describe('gutterMarks', () => {
  it('maps changes to gutter lines', () => {
    const marks = gutterMarks(diffLines(['a', 'b', 'c', 'd'], ['new', 'a', 'B', 'c']));
    expect(marks).toEqual([
      { kind: 'added', start: 1, end: 1 },
      { kind: 'modified', start: 3, end: 3 },
      { kind: 'deleted', start: 4, end: 4 },
    ]);
    expect(gutterMarks(diffLines(['gone', 'a'], ['a']))).toEqual([
      { kind: 'deleted', start: 0, end: 0 },
    ]);
  });
});
