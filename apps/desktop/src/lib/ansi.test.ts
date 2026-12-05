// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { ansiToSegments, color256, stripAnsi } from './ansi';

describe('ansiToSegments', () => {
  it('splits text by colour and style', () => {
    expect(ansiToSegments('\x1b[0;31mValueError\x1b[0m: bad')).toEqual([
      { text: 'ValueError', fg: 1 },
      { text: ': bad' },
    ]);
    expect(ansiToSegments('\x1b[1;92mok\x1b[22m plain-green\x1b[39m')).toEqual([
      { text: 'ok', bold: true, fg: 10 },
      { text: ' plain-green', fg: 10 },
    ]);
  });

  it('reads 256-colour and true-colour codes', () => {
    expect(ansiToSegments('\x1b[38;5;196mx')[0]?.fg).toBe('rgb(255, 0, 0)');
    expect(ansiToSegments('\x1b[38;5;3mx')[0]?.fg).toBe(3);
    expect(ansiToSegments('\x1b[48;2;10;20;30mx')[0]?.bg).toBe('rgb(10, 20, 30)');
    expect(color256(232)).toBe('rgb(8, 8, 8)');
  });

  it('drops other escape sequences and unknown codes', () => {
    expect(stripAnsi('\x1b[2K\x1b[1Gline\x1b]0;title\x07 end\x1b[?25h')).toBe('line end');
    expect(ansiToSegments('\x1b[5;31mblink')).toEqual([{ text: 'blink', fg: 1 }]);
    expect(ansiToSegments('no codes')).toEqual([{ text: 'no codes' }]);
  });

  it('resets with an empty sequence', () => {
    expect(ansiToSegments('\x1b[34ma\x1b[mb')).toEqual([{ text: 'a', fg: 4 }, { text: 'b' }]);
  });
});
