// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { compareCells, encodeField, parseDelimited, parseWithSpans } from './csv';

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

describe('field positions and writing fields', () => {
  it('records where each field and row is', () => {
    const text = 'a,"b,c"\r\nd,e\n';
    const { rows, spans } = parseWithSpans(text, ',');
    expect(rows).toEqual([
      ['a', 'b,c'],
      ['d', 'e'],
    ]);
    expect(spans[0]?.fields.map(([s, e]) => text.slice(s, e))).toEqual(['a', '"b,c"']);
    expect(spans[0]).toMatchObject({ start: 0, end: 9 });
    expect(spans[1]?.fields.map(([s, e]) => text.slice(s, e))).toEqual(['d', 'e']);
    expect(spans[1]).toMatchObject({ start: 9, end: 13 });
    // A last row without a line break, and an empty last field.
    expect(parseWithSpans('x,', ',').spans[0]?.fields).toEqual([
      [0, 1],
      [2, 2],
    ]);
  });

  it('quotes only fields that need it', () => {
    expect(encodeField('plain', ',')).toBe('plain');
    expect(encodeField('a,b', ',')).toBe('"a,b"');
    expect(encodeField('say "hi"', ',')).toBe('"say ""hi"""');
    expect(encodeField('two\nlines', ',')).toBe('"two\nlines"');
    expect(encodeField('a,b', '\t')).toBe('a,b');
    expect(encodeField(' padded', ',')).toBe('" padded"');
  });
});
