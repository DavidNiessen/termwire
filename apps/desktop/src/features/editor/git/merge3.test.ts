// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { initialResult, linesOf, merge2, merge3 } from './merge3';

const L = (s: string) => s.split(' ').filter(Boolean);

/** Merges three texts given as words (one per line); the chunks and the starting result. */
function run(base: string, ours: string, theirs: string) {
  const [b, o, t] = [L(base), L(ours), L(theirs)];
  const m = merge3(b, o, t);
  const r = initialResult(m, b, o, t);
  return { m, chunks: m.chunks.map((c) => c.kind), result: r.lines.join(' '), ranges: r.ranges };
}

describe('merge3', () => {
  it('finds nothing to merge in equal texts', () => {
    expect(run('a b c', 'a b c', 'a b c').chunks).toEqual([]);
  });

  it('applies changes of one side, or the same change of both', () => {
    const r = run('a b c d e', 'a B c d e', 'a b c D e');
    expect(r.chunks).toEqual(['ours', 'theirs']);
    expect(r.result).toBe('a B c D e');
    expect(r.m.chunks[0]).toMatchObject({ base: { start: 1, end: 2 }, ours: { start: 1, end: 2 } });
    expect(run('a b c', 'a X c', 'a X c')).toMatchObject({ chunks: ['both'], result: 'a X c' });
  });

  it('keeps the base where both changed the same lines', () => {
    const r = run('a b c', 'a O c', 'a T c');
    expect(r.chunks).toEqual(['conflict']);
    expect(r.result).toBe('a b c');
    expect(r.ranges).toEqual([{ start: 1, end: 2 }]);
    expect(r.m.chunks[0]?.simple).toBeNull();
  });

  it('groups changes next to each other into a simple conflict', () => {
    // Ours changed b, theirs c: lines next to each other, as git sees them, a conflict.
    const r = run('a b c d', 'a B c d', 'a b C d');
    expect(r.chunks).toEqual(['conflict']);
    expect(r.m.chunks[0]).toMatchObject({
      base: { start: 1, end: 3 },
      ours: { start: 1, end: 3 },
      theirs: { start: 1, end: 3 },
      simple: ['B', 'C'],
    });
  });

  it('places side lines after insertions and deletions before a chunk', () => {
    // Ours inserted two lines at the top and deleted e; theirs changed g.
    const r = run('a b c d e f g h', 'x y a b c d f g h', 'a b c d e f G h');
    expect(r.chunks).toEqual(['ours', 'ours', 'theirs']);
    const g = r.m.chunks[2];
    expect(g?.ours).toEqual({ start: 7, end: 8 });
    expect(g?.theirs).toEqual({ start: 6, end: 7 });
    expect(r.result).toBe('x y a b c d f G h');
    expect(r.ranges[2]).toEqual({ start: 7, end: 8 });
  });

  it('treats insertions at the same place as a conflict, and a deletion against a change', () => {
    const ins = run('a b', 'a X b', 'a Y b');
    expect(ins.chunks).toEqual(['conflict']);
    expect(ins.m.chunks[0]?.simple).toBeNull();
    expect(ins.result).toBe('a b');
    expect(ins.ranges).toEqual([{ start: 1, end: 1 }]);
    const del = run('a b c', 'a c', 'a B c');
    expect(del.chunks).toEqual(['conflict']);
    expect(del.m.chunks[0]).toMatchObject({
      ours: { start: 1, end: 1 },
      theirs: { start: 1, end: 2 },
    });
  });

  it('merges files one side created from nothing', () => {
    const r = run('', 'a b', 'a c');
    expect(r.chunks).toEqual(['conflict']);
    expect(r.result).toBe('');
  });

  it('applies both sides of a simple conflict in base order, ours first at the same place', () => {
    // Ours inserted X before b; theirs changed b: touching, not overlapping.
    const r = run('a b c', 'a X b c', 'a B c');
    expect(r.m.chunks[0]?.simple).toEqual(['X', 'B']);
  });
});

describe('merge2', () => {
  it('keeps the shared lines and makes every difference a conflict', () => {
    const ours = ['a', 'b', 'c', 'd'];
    const theirs = ['a', 'x', 'c', 'd', 'e'];
    const { base, merge } = merge2(ours, theirs);
    expect(base).toEqual(['a', 'c', 'd']);
    expect(merge.chunks).toEqual([
      {
        kind: 'conflict',
        base: { start: 1, end: 1 },
        ours: { start: 1, end: 2 },
        theirs: { start: 1, end: 2 },
        simple: null,
      },
      {
        kind: 'conflict',
        base: { start: 3, end: 3 },
        ours: { start: 4, end: 4 },
        theirs: { start: 4, end: 5 },
        simple: null,
      },
    ]);
    expect(initialResult(merge, base, ours, theirs).lines).toEqual(['a', 'c', 'd']);
  });
});

describe('linesOf', () => {
  it('splits lines and finds the usual line ending', () => {
    expect(linesOf('a\nb\n')).toEqual({ lines: ['a', 'b', ''], eol: '\n' });
    expect(linesOf('a\r\nb\r\nc\n')).toEqual({ lines: ['a', 'b', 'c', ''], eol: '\r\n' });
    expect(linesOf('')).toEqual({ lines: [''], eol: '\n' });
  });
});
