// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { Card } from './blockView/controller';
import { logDoc, logOf, restoredCards, savedAt } from './savedLog';

const line = (text: string) => ({ runs: [{ text, style: {} }] });
const card = (key: number, command: string, output: string[]): Card => ({
  key,
  blockId: key,
  kind: 'command',
  command,
  cwd: '/src',
  exit: 0,
  startedAt: 1,
  finishedAt: 2,
  prompt: [line(`$ ${command}`)],
  output: output.map(line),
  outputText: output.join('\n'),
});

describe('saved logs', () => {
  it('names a vault document the backend accepts', () => {
    expect(logDoc('0190c4f2-1234-7abc-8def-0123456789ab')).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  });

  it('keeps the newest lines, without images', () => {
    const img = { ...line('pic'), images: [{ src: 'data:', col: 0, cols: 2, rows: 2 }] };
    const cards = [card(1, 'old', ['a', 'b', 'c']), { ...card(2, 'new', ['d']), output: [img] }];
    const log = logOf(cards, 99, 3);
    expect(log.savedAt).toBe(99);
    expect(log.cards.map((c) => c.command)).toEqual(['new']);
    expect(log.cards[0]?.output[0]?.images).toBeUndefined();
    // One card longer than the limit is still kept.
    expect(logOf([card(1, 'big', ['a', 'b', 'c', 'd'])], 0, 2).cards).toHaveLength(1);
  });

  it('restores the cards with keys of their own, and nothing from a document it does not know', () => {
    const saved = JSON.parse(JSON.stringify(logOf([card(1, 'ls', ['a']), card(2, 'pwd', [])], 7)));
    const cards = restoredCards(saved, -10);
    expect(cards?.map((c) => [c.key, c.blockId, c.command])).toEqual([
      [-10, null, 'ls'],
      [-11, null, 'pwd'],
    ]);
    expect(savedAt(saved)).toBe(7);
    expect(restoredCards(null)).toBeNull();
    expect(restoredCards({ version: 2, cards: [] })).toBeNull();
    expect(restoredCards({ version: 1, cards: [{ kind: 'command', prompt: 'x' }] })).toEqual([]);
  });
});
