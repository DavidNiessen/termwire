// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { boxCells, caretCell, overlayRow } from './inputBox';

describe('boxCells', () => {
  it('lays the command out from where it starts, wrapping at the last column', () => {
    const cells = boxCells('abcdef', { line: 3, col: 7 }, 10);
    expect(cells.map((c) => [c.row, c.col, c.text])).toEqual([
      [3, 7, 'a'],
      [3, 8, 'b'],
      [3, 9, 'c'],
      [4, 0, 'd'],
      [4, 1, 'e'],
      [4, 2, 'f'],
    ]);
  });

  it('starts each line after the first at the start of a row', () => {
    const cells = boxCells('ab\ncd', { line: 0, col: 5 }, 10);
    expect(cells.map((c) => [c.row, c.col, c.text, c.offset])).toEqual([
      [0, 5, 'a', 0],
      [0, 6, 'b', 1],
      [1, 0, 'c', 3],
      [1, 1, 'd', 4],
    ]);
  });

  it('gives wide characters two cells', () => {
    const cells = boxCells('日本x', { line: 0, col: 0 }, 10);
    expect(cells.map((c) => [c.col, c.width])).toEqual([
      [0, 2],
      [2, 2],
      [4, 1],
    ]);
  });
});

describe('caretCell', () => {
  it('is after the character before it', () => {
    expect(caretCell('abc', 2, { line: 1, col: 4 }, 10)).toEqual({ row: 1, col: 6 });
    expect(caretCell('abc', 3, { line: 1, col: 8 }, 10)).toEqual({ row: 2, col: 1 });
  });

  it('is at the start of a new empty line', () => {
    expect(caretCell('ab\n', 3, { line: 1, col: 4 }, 10)).toEqual({ row: 2, col: 0 });
  });
});

describe('overlayRow', () => {
  it('puts the box over the prompt on its row', () => {
    const prompt = ['m', 'e', '$', ' '];
    const cells = boxCells('ls -l', { line: 0, col: 4 }, 20);
    expect(overlayRow(prompt, cells, 20)).toBe('me$ ls -l');
  });

  it('keeps what is past the box and drops empty cells at the end', () => {
    const row = [...'abcdefgh'.split(''), null, null];
    const cells = boxCells('XY', { line: 0, col: 2 }, 20);
    expect(overlayRow(row, cells, 20)).toBe('abXYefgh');
  });

  it('keeps a space typed at the end of the command', () => {
    const cells = boxCells('ls ', { line: 0, col: 4 }, 20);
    expect(overlayRow(['m', 'e', '$', ' ', null, null], cells, 20)).toBe('me$ ls ');
  });
});
