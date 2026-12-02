// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { ConPtyScreen } from './mockConpty';

describe('ConPtyScreen', () => {
  it('keeps what the shell writes, wrapping long lines', () => {
    const s = new ConPtyScreen(10, 4);
    s.write('\x1b[31mhello\x1b[0m\r\n\x1b]133;A\x07abcdefghijkl');
    expect(s.text()).toEqual(['hello', 'abcdefghij', 'kl', '']);
    expect(s.cursor()).toEqual({ x: 2, y: 2 });
  });

  it('rewraps on a narrower screen and moves the rows down where there is room', () => {
    const s = new ConPtyScreen(10, 5);
    s.write('abcdefgh\r\n> ');
    s.resize(4, 5);
    expect(s.text()).toEqual(['abcd', 'efgh', '>', '', '']);
    expect(s.cursor()).toEqual({ x: 2, y: 2 });
  });

  it('loses the rows that no longer fit at the top', () => {
    const s = new ConPtyScreen(10, 3);
    s.write('one\r\nabcdefgh\r\n> ');
    s.resize(4, 3);
    expect(s.text()).toEqual(['abcd', 'efgh', '>']);
    expect(s.cursor()).toEqual({ x: 2, y: 2 });
  });

  it('unwraps on a wider screen: the rows move up', () => {
    const s = new ConPtyScreen(4, 4);
    s.write('abcdefgh\r\n> ');
    s.resize(10, 4);
    expect(s.text()).toEqual(['abcdefgh', '>', '', '']);
    expect(s.cursor()).toEqual({ x: 2, y: 1 });
  });

  it('paints every row at its position, then puts the cursor back', () => {
    const s = new ConPtyScreen(6, 2);
    s.write('ab\r\n> ');
    expect(s.paint()).toBe('\x1b[?25l\x1b[1;1Hab\x1b[K\x1b[2;1H>\x1b[K\x1b[2;3H\x1b[?25h');
  });
});
