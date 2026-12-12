// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { insertionIndex, placeChip } from './promptChipDrag';

/** A chip box at column `col` of row `row` (chips 40px wide, rows 20px high). */
const box = (row: number, col: number) => ({
  top: row * 20,
  bottom: row * 20 + 16,
  left: col * 50,
  width: 40,
});

describe('prompt chip drag', () => {
  it('puts a chip at a place among the others', () => {
    expect(placeChip(['cwd', 'git'], 'user', 0)).toEqual(['user', 'cwd', 'git']);
    expect(placeChip(['cwd', 'git'], 'user', 1)).toEqual(['cwd', 'user', 'git']);
    expect(placeChip(['cwd', 'git'], 'user', 9)).toEqual(['cwd', 'git', 'user']);
    expect(placeChip(['cwd', 'git'], 'user', -1)).toEqual(['user', 'cwd', 'git']);
    // A chip already there moves (its index counts among the others).
    expect(placeChip(['cwd', 'git', 'user'], 'cwd', 2)).toEqual(['git', 'user', 'cwd']);
    expect(placeChip(['cwd', 'git', 'user'], 'user', 0)).toEqual(['user', 'cwd', 'git']);
  });

  it('counts the chips before a point, in reading order over wrapped rows', () => {
    const rects = [box(0, 0), box(0, 1), box(0, 2), box(1, 0), box(1, 1)];
    // Left of the first chip's middle, right of it, past the end of the first row.
    expect(insertionIndex(rects, 5, 8)).toBe(0);
    expect(insertionIndex(rects, 25, 8)).toBe(1);
    expect(insertionIndex(rects, 400, 8)).toBe(3);
    // On the second row: the whole first row comes before.
    expect(insertionIndex(rects, 5, 28)).toBe(3);
    expect(insertionIndex(rects, 75, 28)).toBe(5);
    // Below all rows (e.g. over the line typed on): at the end.
    expect(insertionIndex(rects, 5, 90)).toBe(5);
    expect(insertionIndex([], 5, 5)).toBe(0);
  });
});
