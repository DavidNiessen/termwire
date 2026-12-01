// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import {
  copyKey,
  motion,
  nextWordStart,
  prevWordStart,
  selectionLength,
  selectionRange,
  wordEnd,
  type CopyContext,
  type CopyState,
} from './copyMode';

function ctx(lines: string[], cols = 20, rows = 3, viewportY = 0): CopyContext {
  return {
    text: (r) => (lines[r] ?? '').padEnd(cols),
    length: lines.length,
    cols,
    rows,
    viewportY,
  };
}

const at = (row: number, col: number): CopyState => ({
  cursor: { row, col },
  anchor: null,
  lines: false,
});

describe('copy mode motions', () => {
  const c = ctx(['git push origin', '  main --force', 'done.']);

  it('moves by word across punctuation and rows', () => {
    expect(nextWordStart(c, { row: 0, col: 0 })).toEqual({ row: 0, col: 4 });
    expect(nextWordStart(c, { row: 0, col: 9 })).toEqual({ row: 1, col: 2 });
    expect(prevWordStart(c, { row: 1, col: 2 })).toEqual({ row: 0, col: 9 });
    expect(wordEnd(c, { row: 0, col: 0 })).toEqual({ row: 0, col: 2 });
    expect(nextWordStart(c, { row: 1, col: 2 })).toEqual({ row: 1, col: 7 });
  });

  it('moves within the line and the buffer', () => {
    expect(motion(c, { row: 1, col: 10 }, { key: '^' })).toEqual({ row: 1, col: 2 });
    expect(motion(c, { row: 1, col: 0 }, { key: '$' })).toEqual({ row: 1, col: 13 });
    expect(motion(c, { row: 1, col: 5 }, { key: 'G' })).toEqual({ row: 2, col: 0 });
    expect(motion(c, { row: 0, col: 0 }, { key: 'k' })).toEqual({ row: 0, col: 0 });
    expect(motion(c, { row: 0, col: 0 }, { key: 'd', ctrl: true })).toEqual({ row: 1, col: 0 });
    expect(motion(c, { row: 0, col: 0 }, { key: 'x' })).toBeNull();
  });
});

describe('copy mode selection', () => {
  const c = ctx(['abc', 'defgh', 'ij'], 10);

  it('selects characters with v and lines with V', () => {
    let s = at(0, 1);
    s = (copyKey(c, s, { key: 'v' }) as { state: CopyState }).state;
    s = (copyKey(c, s, { key: 'j' }) as { state: CopyState }).state;
    const r = selectionRange(c, s);
    expect(r).toEqual({ start: { row: 0, col: 1 }, end: { row: 1, col: 1 } });
    expect(selectionLength(c, r)).toBe(11);
    const lines = (copyKey(c, s, { key: 'V' }) as { state: CopyState }).state;
    expect(selectionRange(c, lines)).toEqual({
      start: { row: 0, col: 0 },
      end: { row: 1, col: 9 },
    });
  });

  it('orders a selection made backwards, and swaps ends with o', () => {
    const s: CopyState = { cursor: { row: 0, col: 0 }, anchor: { row: 1, col: 3 }, lines: false };
    expect(selectionRange(c, s).start).toEqual({ row: 0, col: 0 });
    const o = copyKey(c, s, { key: 'o' });
    expect(o).toEqual({ kind: 'move', state: { ...s, cursor: s.anchor, anchor: s.cursor } });
  });

  it('copies, clears and leaves', () => {
    const sel: CopyState = { ...at(0, 0), anchor: { row: 0, col: 2 } };
    expect(copyKey(c, sel, { key: 'y' }).kind).toBe('copy');
    expect(copyKey(c, sel, { key: 'Escape' })).toEqual({
      kind: 'move',
      state: { ...sel, anchor: null, lines: false },
    });
    expect(copyKey(c, at(0, 0), { key: 'Escape' }).kind).toBe('exit');
    expect(copyKey(c, at(0, 0), { key: 'q' }).kind).toBe('exit');
    // Without a selection, the cursor's line is copied.
    expect(selectionRange(c, at(1, 3))).toEqual({
      start: { row: 1, col: 0 },
      end: { row: 1, col: 9 },
    });
  });
});
