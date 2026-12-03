// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { CompletionItem } from '@/lib/ipc';

import { clickKeys } from '../keys';

import { acceptKeys } from './controller';
import { lineAtCursor, readInput, readLayout, wordBefore, type BufferLike } from './inputLine';

/** A screen of `cols` columns; rows starting with `↪` continue the previous row. */
function screen(rows: string[], cursor: [number, number], type: BufferLike['type'] = 'normal') {
  const lines = rows.map((r) => {
    const isWrapped = r.startsWith('↪');
    const text = isWrapped ? r.slice(1) : r;
    return {
      isWrapped,
      translateToString: (trimRight = false, start = 0, end?: number) => {
        const s = text.slice(start, end);
        return trimRight ? s.trimEnd() : s;
      },
    };
  });
  const buf: BufferLike = {
    type,
    cursorX: cursor[0],
    cursorY: cursor[1],
    baseY: 0,
    getLine: (y) => lines[y],
  };
  return buf;
}

describe('readInput', () => {
  it('reads from the shell integration mark to the end of the line', () => {
    const buf = screen(['user@host:~$ git checkout main'], [20, 0]);
    expect(readInput(buf, { line: 0, col: 13 })).toEqual({
      line: 'git checkout main',
      cursor: 7,
    });
  });

  it('keeps a trailing space before the cursor', () => {
    const buf = screen(['$ git '], [6, 0]);
    expect(readInput(buf, { line: 0, col: 2 })).toEqual({ line: 'git ', cursor: 4 });
  });

  it('joins wrapped rows', () => {
    const buf = screen(['$ echo aaaa', '↪bbbb cc'], [7, 1]);
    expect(readInput(buf, { line: 0, col: 2 })).toEqual({ line: 'echo aaaabbbb cc', cursor: 16 });
  });

  it('reads a command with several lines, past the continuation prompt', () => {
    const buf = screen(['$ for i in 1 2; do   ', '>> echo $i', '>> done'], [9, 1]);
    expect(readLayout(buf, { line: 0, col: 2 }, { continuation: '>> ', rows: 2 })).toEqual({
      line: 'for i in 1 2; do\necho $i\ndone',
      cursor: 23,
      starts: [
        { row: 0, col: 2 },
        { row: 1, col: 3 },
        { row: 2, col: 3 },
      ],
    });
  });

  it('reads lines under the cursor only as far as the command was seen to reach', () => {
    // A completion list under the line typed on is not part of it.
    const buf = screen(['$ echo one', 'echo two', 'file1  file2'], [4, 0]);
    expect(readInput(buf, { line: 0, col: 2 }, { rows: 1 })).toEqual({
      line: 'echo one\necho two',
      cursor: 2,
    });
    expect(readInput(buf, { line: 0, col: 2 })).toEqual({ line: 'echo one', cursor: 2 });
  });

  it('keeps wrapped rows and empty lines inside a command', () => {
    const buf = screen(['$ echo aaaa', '↪bbbb', '', 'echo c', ''], [6, 3]);
    expect(readLayout(buf, { line: 0, col: 2 }, { rows: 3 })).toEqual({
      line: 'echo aaaabbbb\n\necho c',
      cursor: 21,
      starts: [
        { row: 0, col: 2 },
        { row: 2, col: 0 },
        { row: 3, col: 0 },
      ],
    });
    // An empty line under the cursor the command reached is one of its lines.
    expect(readLayout(buf, { line: 0, col: 2 }, { rows: 4 })).toEqual({
      line: 'echo aaaabbbb\n\necho c\n',
      cursor: 21,
      starts: [
        { row: 0, col: 2 },
        { row: 2, col: 0 },
        { row: 3, col: 0 },
        { row: 4, col: 0 },
      ],
    });
  });

  it('reads all of a long command at a marked prompt, empty lines too', () => {
    // Twenty empty lines typed with Shift+Enter, the cursor on the last.
    const buf = screen(['$ ', ...Array<string>(20).fill('')], [0, 20]);
    const layout = readLayout(buf, { line: 0, col: 2 });
    expect(layout?.line).toBe('\n'.repeat(20));
    expect(layout?.cursor).toBe(20);
    expect(layout?.starts).toHaveLength(21);
  });

  it('finds the prompt without shell integration', () => {
    expect(readInput(screen(['root@box:/etc# ls -l'], [20, 0]), null)).toEqual({
      line: 'ls -l',
      cursor: 5,
    });
    expect(readInput(screen(['~/src ❯ git st'], [14, 0]), null)?.line).toBe('git st');
  });

  it('takes the first prompt terminator, not one in the command', () => {
    const buf = screen(['$ echo a > b'], [12, 0]);
    expect(readInput(buf, null)).toEqual({ line: 'echo a > b', cursor: 10 });
  });

  it('ignores full-screen programs and lines without a prompt', () => {
    expect(readInput(screen(['$ vim'], [5, 0], 'alternate'), null)).toBeNull();
    expect(readInput(screen(['Downloading 45%'], [15, 0]), null)).toBeNull();
  });
});

describe('click on a command with empty lines', () => {
  // What Windows PowerShell 5.1 draws for `dddddd`, an empty line, `ffff` twice, an empty line
  // and `eeee`, under two rows of chips: the lines start at the left edge.
  const buf = screen(['', '', 'dddddd', '', 'ffff', 'ffff', '', 'eeee'], [4, 7]);
  const layout = readLayout(buf, { line: 2, col: 0 })!;
  const LEFT = '\x1b[D';

  it('reads every line, the empty ones included', () => {
    expect(layout.line).toBe('dddddd\n\nffff\nffff\n\neeee');
    expect(layout.cursor).toBe(23);
  });

  it('reaches the empty lines under the cursor once the cursor went up', () => {
    const up = screen(['', '', 'dddddd', '', 'ffff', 'ffff', '', 'eeee', '', ''], [0, 2]);
    const l = readLayout(up, { line: 2, col: 0 }, { rows: 7 })!;
    expect(l.line).toBe('dddddd\n\nffff\nffff\n\neeee\n\n');
    expect(clickKeys(l, 9, 0, 80)).toBe('\x1b[C'.repeat(25));
  });

  it('moves to the empty line clicked, not to the line under it', () => {
    expect(clickKeys(layout, 3, 0, 80)).toBe(LEFT.repeat(16));
    expect(clickKeys(layout, 3, 5, 80)).toBe(LEFT.repeat(16));
    expect(clickKeys(layout, 4, 0, 80)).toBe(LEFT.repeat(15));
    expect(clickKeys(layout, 6, 2, 80)).toBe(LEFT.repeat(5));
  });
});

describe('lineAtCursor', () => {
  it('returns the line of a multi-line command the cursor is on', () => {
    expect(lineAtCursor({ line: 'echo one\ngit st\nls', cursor: 15 })).toEqual({
      line: 'git st',
      cursor: 6,
      offset: 9,
    });
    expect(lineAtCursor({ line: 'ls -l', cursor: 2 })).toEqual({
      line: 'ls -l',
      cursor: 2,
      offset: 0,
    });
  });
});

describe('wordBefore', () => {
  it('returns the word at the cursor', () => {
    expect(wordBefore({ line: 'git chec main', cursor: 8 })).toBe('chec');
    expect(wordBefore({ line: 'git ', cursor: 4 })).toBe('');
  });
});

describe('acceptKeys', () => {
  const item = (over: Partial<CompletionItem>): CompletionItem => ({
    text: 'checkout',
    label: 'checkout',
    description: null,
    kind: 'subcommand',
    deleteBefore: 2,
    deleteAfter: 0,
    ...over,
  });

  it('deletes the typed part, types the suggestion and a space', () => {
    expect(acceptKeys(item({}))).toBe('\x7f\x7fcheckout ');
  });

  it('leaves directories and options with a value open', () => {
    expect(acceptKeys(item({ kind: 'path', text: 'src/', deleteBefore: 1 }))).toBe('\x7fsrc/');
    expect(acceptKeys(item({ kind: 'option', text: '--color=', deleteBefore: 0 }))).toBe(
      '--color=',
    );
  });

  it('does not add a space after a whole command from history', () => {
    expect(
      acceptKeys(item({ kind: 'history', text: 'git status', deleteBefore: 3, deleteAfter: 1 })),
    ).toBe('\x7f\x7f\x7f\x1b[3~git status');
  });
});
