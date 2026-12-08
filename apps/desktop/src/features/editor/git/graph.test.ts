// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { layoutGraph, shownRefs, type GraphCommit } from './graph';

const c = (commit: string, ...parents: string[]): GraphCommit => ({ commit, parents });

/** The lines of a row as `upper a→b` / `lower a→b`, sorted. */
const linesOf = (row: ReturnType<typeof layoutGraph>[number]) =>
  row.lines.map((l) => `${l.half} ${String(l.from)}→${String(l.to)}`).sort();

describe('layoutGraph', () => {
  it('keeps a straight history in one lane', () => {
    const rows = layoutGraph([c('c', 'b'), c('b', 'a'), c('a')]);
    expect(rows.map((r) => r.lane)).toEqual([0, 0, 0]);
    expect(linesOf(rows[0]!)).toEqual(['lower 0→0']);
    expect(linesOf(rows[1]!)).toEqual(['lower 0→0', 'upper 0→0']);
    // The first commit: nothing below it.
    expect(linesOf(rows[2]!)).toEqual(['upper 0→0']);
    expect(rows.every((r) => r.width === 1)).toBe(true);
  });

  it('opens a lane for a merged branch and closes it where it forked', () => {
    // m merges s into b; s and b both come from a.
    const rows = layoutGraph([c('m', 'b', 's'), c('s', 'a'), c('b', 'a'), c('a')]);
    expect(rows.map((r) => r.lane)).toEqual([0, 1, 0, 0]);
    // The merge: down its own lane and over to the new one.
    expect(linesOf(rows[0]!)).toEqual(['lower 0→0', 'lower 0→1']);
    // s, in lane 1; lane 0 passes by.
    expect(linesOf(rows[1]!)).toEqual(['lower 0→0', 'lower 1→1', 'upper 0→0', 'upper 1→1']);
    // a: both lanes meet at its dot.
    expect(linesOf(rows[3]!)).toEqual(['upper 0→0', 'upper 1→0']);
    expect(rows[3]!.width).toBe(2);
  });

  it('starts branches whose newest commit nothing leads to in a free lane', () => {
    // Two branches, x and y, from a; x's head comes first.
    const rows = layoutGraph([c('x', 'a'), c('y', 'a'), c('a')]);
    expect(rows.map((r) => r.lane)).toEqual([0, 1, 0]);
    expect(linesOf(rows[1]!)).toEqual(['lower 0→0', 'lower 1→1', 'upper 0→0']);
    expect(linesOf(rows[2]!)).toEqual(['upper 0→0', 'upper 1→0']);
  });

  it('reuses a freed lane', () => {
    const rows = layoutGraph([
      c('m', 'b', 's'),
      c('s', 'b'),
      c('b', 'a'),
      // A second branch head after lane 1 was freed by b.
      c('z', 'a'),
      c('a'),
    ]);
    expect(rows.map((r) => r.lane)).toEqual([0, 1, 0, 1, 0]);
  });

  it('meets lanes that wait for the same commit at its dot', () => {
    // m2 merges p, which its first parent q also comes from.
    const rows = layoutGraph([c('m2', 'q', 'p'), c('q', 'p'), c('p')]);
    expect(rows.map((r) => r.lane)).toEqual([0, 0, 0]);
    expect(linesOf(rows[0]!)).toEqual(['lower 0→0', 'lower 0→1']);
    expect(linesOf(rows[2]!)).toEqual(['upper 0→0', 'upper 1→0']);
  });
});

describe('shownRefs', () => {
  const ref = (name: string, kind: 'head' | 'branch' | 'remote' | 'tag', current = false) => ({
    name,
    kind,
    current,
  });

  it('puts the current branch first, then branches, tags and remote branches', () => {
    const refs = [
      ref('origin/release/1.0', 'remote'),
      ref('v1', 'tag'),
      ref('fix', 'branch'),
      ref('main', 'branch', true),
    ];
    expect(shownRefs(refs).map((r) => r.name)).toEqual(['main', 'fix', 'v1', 'origin/release/1.0']);
  });

  it('shows a branch in sync with its remote branches as one', () => {
    const refs = [
      ref('origin/feature/x', 'remote'),
      ref('feature/x', 'branch'),
      ref('upstream/feature/x', 'remote'),
      ref('origin/main', 'remote'),
    ];
    expect(shownRefs(refs)).toEqual([
      {
        name: 'feature/x',
        kind: 'branch',
        current: false,
        remotes: ['origin/feature/x', 'upstream/feature/x'],
      },
      { name: 'origin/main', kind: 'remote', current: false, remotes: [] },
    ]);
  });
});
