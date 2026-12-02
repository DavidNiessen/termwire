// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { compareCells, parseDelimited } from './csv';

describe('delimited text', () => {
  it('parses quotes, escapes and line endings', () => {
    expect(parseDelimited('a,b\r\n"x, y","say ""hi"""\n"multi\nline",2', ',')).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"'],
      ['multi\nline', '2'],
    ]);
    expect(parseDelimited('a\tb\n', '\t')).toEqual([['a', 'b']]);
    expect(parseDelimited('', ',')).toEqual([]);
    expect(parseDelimited('a,b\nc,d\ne,f', ',', 2)).toHaveLength(2);
  });

  it('sorts numbers as numbers', () => {
    const cells = ['10', '9', '1,000', 'b', 'a'];
    expect([...cells].sort(compareCells)).toEqual(['9', '10', '1,000', 'a', 'b']);
  });
});
