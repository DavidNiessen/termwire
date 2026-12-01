// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { Card } from './controller';
import { searchCards, searchRegex, searchRows } from './search';

const line = (text: string) => ({ runs: [{ text, style: {} }] });
const card = (key: number, prompt: string, output: string[]): Card => ({
  key,
  blockId: key,
  kind: 'command',
  command: prompt,
  cwd: null,
  exit: 0,
  startedAt: null,
  finishedAt: null,
  prompt: [line(`$ ${prompt}`)],
  output: output.map(line),
  outputText: output.join('\n'),
});

const opts = { caseSensitive: false, regex: false, wholeWord: false };

describe('searchCards', () => {
  it('finds matches in headers and output, in order', () => {
    const cards = [card(1, 'ls', ['Foo.txt', 'bar foo']), card(2, 'cat foo', [])];
    expect(searchCards(cards, 'foo', opts)).toEqual([
      { key: 1, line: 0, start: 0, end: 3 },
      { key: 1, line: 1, start: 4, end: 7 },
      { key: 2, line: -1, start: 6, end: 9 },
    ]);
  });

  it('honours case, whole words and expressions', () => {
    const cards = [card(1, 'x', ['foo food Foo'])];
    expect(searchCards(cards, 'Foo', { ...opts, caseSensitive: true })).toHaveLength(1);
    expect(searchCards(cards, 'foo', { ...opts, wholeWord: true })).toHaveLength(2);
    expect(searchCards(cards, 'fo+d', { ...opts, regex: true })).toHaveLength(1);
  });

  it('ignores invalid expressions and empty matches', () => {
    expect(searchRegex('(', { ...opts, regex: true })).toBeNull();
    expect(searchCards([card(1, 'x', ['abc'])], 'z*', { ...opts, regex: true })).toEqual([]);
  });

  it('finds matches in terminal rows by buffer row', () => {
    expect(searchRows(['tail', 'log line 1', 'log line 2'], 40, 'line', opts)).toEqual([
      { row: 41, start: 4, end: 8 },
      { row: 42, start: 4, end: 8 },
    ]);
  });
});
