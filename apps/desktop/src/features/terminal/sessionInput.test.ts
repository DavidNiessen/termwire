// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { chunkUtf8, inputWriter } from './sessionInput';

const utf8 = (s: string) => new TextEncoder().encode(s).length;

describe('chunkUtf8', () => {
  it('keeps input that fits whole', () => {
    expect(chunkUtf8('')).toEqual([]);
    expect(chunkUtf8('ls -la\r')).toEqual(['ls -la\r']);
    expect(chunkUtf8('abcd', 4)).toEqual(['abcd']);
  });

  it('cuts by UTF-8 bytes, between characters', () => {
    expect(chunkUtf8('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij']);
    // ä and € are two and three bytes: never cut inside one.
    expect(chunkUtf8('aäää€€', 4)).toEqual(['aä', 'ää', '€', '€']);
    // A surrogate pair (🚀, four bytes) stays whole.
    expect(chunkUtf8('a🚀b🚀', 5)).toEqual(['a🚀', 'b🚀']);
    expect(chunkUtf8('🚀🚀', 4)).toEqual(['🚀', '🚀']);
    // A lone surrogate counts as U+FFFD (three bytes).
    expect(chunkUtf8('a\ud83dbc', 4)).toEqual(['a\ud83d', 'bc']);
  });

  it('makes parts the core takes, which join to the input', () => {
    const text = 'x€🚀ü\n'.repeat(50_000);
    const parts = chunkUtf8(text, 64 * 1024);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join('')).toBe(text);
    for (const p of parts) expect(utf8(p)).toBeLessThanOrEqual(64 * 1024);
  });

  it('gives a character larger than the limit a part of its own', () => {
    expect(chunkUtf8('a🚀', 2)).toEqual(['a', '🚀']);
  });
});

describe('inputWriter', () => {
  it('sends input that fits at once, and a long one in parts, in order', async () => {
    const log: string[] = [];
    const resolvers: (() => void)[] = [];
    const write = (id: string, data: string) =>
      new Promise<void>((resolve) => {
        log.push(`${id}:${data}`);
        resolvers.push(resolve);
      });
    const send = inputWriter(write, 4);
    send('s', 'ab');
    expect(log).toEqual(['s:ab']);
    send('s', 'cdefgh');
    send('s', 'i');
    await Promise.resolve();
    await Promise.resolve();
    // The second part waits until the first is taken; `i` waits behind both.
    expect(log).toEqual(['s:ab', 's:cdef']);
    while (log.length < 4) {
      resolvers.shift()?.();
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(log).toEqual(['s:ab', 's:cdef', 's:gh', 's:i']);
    resolvers.forEach((r) => r());
    await new Promise((r) => setTimeout(r, 0));
    // Nothing waits any more: input that fits goes at once again.
    send('s', 'j');
    expect(log.at(-1)).toBe('s:j');
  });

  it('drops the rest of an input after a part fails, and goes on with the next', async () => {
    const log: string[] = [];
    const send = inputWriter((_id, data) => {
      log.push(data);
      return data === 'abcd' ? Promise.reject(new Error('gone')) : Promise.resolve();
    }, 4);
    send('s', 'abcdef');
    send('s', 'xy');
    await new Promise((r) => setTimeout(r, 0));
    expect(log).toEqual(['abcd', 'xy']);
  });
});
