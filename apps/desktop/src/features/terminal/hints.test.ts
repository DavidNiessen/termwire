// SPDX-License-Identifier: GPL-3.0-or-later
import { Terminal } from '@xterm/xterm';
import { describe, expect, it } from 'vitest';

import { findMatches, hintsFor, makeLabels, screenLines } from './hints';

const kinds = (text: string) => findMatches(text).map((m) => [m.kind, m.text]);

describe('hint matching', () => {
  it('finds links without the punctuation around them', () => {
    expect(kinds('see https://example.com/a?b=1.')).toEqual([['url', 'https://example.com/a?b=1']]);
    expect(kinds('(https://en.wikipedia.org/wiki/X_(y))')).toEqual([
      ['url', 'https://en.wikipedia.org/wiki/X_(y)'],
    ]);
  });

  it('finds IP addresses with ports, but not versions or times', () => {
    expect(kinds('listening on 10.0.0.12:8080')).toEqual([['ip', '10.0.0.12:8080']]);
    expect(kinds('fe80::1ff:fe23:4567:890a dev eth0')).toEqual([
      ['ip', 'fe80::1ff:fe23:4567:890a'],
    ]);
    expect(kinds('at 12:30:45 v1.2.3.4.5 999.1.1.1')).toEqual([]);
  });

  it('finds paths, with line numbers', () => {
    expect(kinds('error in src/app/main.ts:12:5 and /etc/hosts')).toEqual([
      ['path', 'src/app/main.ts:12:5'],
      ['path', '/etc/hosts'],
    ]);
    expect(kinds('cd ~/projects/termwire')).toEqual([['path', '~/projects/termwire']]);
    expect(kinds('half is 1/2, date 12/05')).toEqual([]);
    expect(kinds('GNU/Linux and/or src/lib.rs')).toEqual([['path', 'src/lib.rs']]);
  });

  it('finds UUIDs and hashes, links first', () => {
    expect(kinds('commit 4b0f4f332d2c262644e11cc7f2be19bc5e0f53fb')).toEqual([
      ['hash', '4b0f4f332d2c262644e11cc7f2be19bc5e0f53fb'],
    ]);
    expect(kinds('id 123e4567-e89b-12d3-a456-426614174000')).toEqual([
      ['uuid', '123e4567-e89b-12d3-a456-426614174000'],
    ]);
    // A hash inside a link belongs to the link.
    expect(kinds('https://github.com/o/r/commit/4b0f4f3')).toEqual([
      ['url', 'https://github.com/o/r/commit/4b0f4f3'],
    ]);
    // Plain numbers and words are not hashes.
    expect(kinds('1234567 deadbeef')).toEqual([]);
  });
});

describe('labels', () => {
  it('are single keys while they last, then all of the same length', () => {
    expect(makeLabels(3)).toEqual(['a', 's', 'd']);
    const many = makeLabels(30);
    expect(new Set(many).size).toBe(30);
    expect(many.every((l) => l.length === 2)).toBe(true);
  });
});

describe('screen hints', () => {
  const write = (t: Terminal, data: string) =>
    new Promise<void>((resolve) => {
      t.write(data, resolve);
    });

  it('labels a link that wraps, once per distinct text', async () => {
    const t = new Terminal({ cols: 20, rows: 5, allowProposedApi: true });
    await write(t, 'go https://example.com/very/long\r\n10.0.0.1 and 10.0.0.1');
    const hints = hintsFor(screenLines(t.buffer.active, t.rows), t.rows);
    expect(hints.map((h) => [h.label, h.text, h.row, h.col])).toEqual([
      ['a', 'https://example.com/very/long', 0, 3],
      ['s', '10.0.0.1', 2, 0],
      ['s', '10.0.0.1', 2, 13],
    ]);
    t.dispose();
  });
});
