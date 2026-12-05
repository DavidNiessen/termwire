// SPDX-License-Identifier: GPL-3.0-or-later
import { Terminal } from '@xterm/xterm';
import { describe, expect, it } from 'vitest';

import { DEFAULT_RULES, compileRules, isValidPattern, lineMatches } from './highlight';

/** The matches in the first row after `data` is written to a terminal. */
async function matchesOf(data: string, extra = compileRules([])) {
  const term = new Terminal({ cols: 80, rows: 5, allowProposedApi: true });
  await new Promise<void>((done) => term.write(data, done));
  const row = term.buffer.active.getLine(0);
  const text = (m: { x: number; width: number }) =>
    row?.translateToString(true, m.x, m.x + m.width);
  const out = lineMatches(term, 0, extra).map((m) => ({ text: text(m), color: m.color }));
  term.dispose();
  return out;
}

function hits(text: string): string[] {
  const out: string[] = [];
  for (const r of DEFAULT_RULES) {
    r.re.lastIndex = 0;
    for (const m of text.matchAll(r.re)) out.push(m[0]);
  }
  return out;
}

describe('output highlighting', () => {
  it('finds the usual suspects', () => {
    expect(hits('2026-11-27T10:00:01Z ERROR request 7f3a2c1 failed')).toEqual(
      expect.arrayContaining(['2026-11-27T10:00:01Z', 'ERROR', 'failed', '7f3a2c1']),
    );
    expect(hits('HTTP/1.1 503 Service Unavailable')).toContain('503');
    expect(hits('ether 02:42:ac:11:00:02 inet 172.17.0.2/16')).toEqual(
      expect.arrayContaining(['02:42:ac:11:00:02', '172.17.0.2/16']),
    );
    expect(hits('id 123e4567-e89b-12d3-a456-426614174000')).toContain(
      '123e4567-e89b-12d3-a456-426614174000',
    );
    // Plain numbers and words are not hashes.
    expect(hits('copied 12345678 bytes in deadbeef')).not.toContain('12345678');
  });

  it('compiles user rules and skips invalid ones', () => {
    const rules = compileRules([
      { pattern: 'prod-\\w+', color: '#ff0000', caseSensitive: false },
      { pattern: '(', color: '#ff0000', caseSensitive: false },
      { pattern: 'x*', color: '#ff0000', caseSensitive: false },
      { pattern: 'ok', color: 'red', caseSensitive: false },
    ]);
    expect(rules).toHaveLength(1);
    expect('PROD-db1'.match(rules[0]?.re ?? /$^/)).toBeTruthy();
    expect(isValidPattern('a+')).toBe(true);
    expect(isValidPattern('(')).toBe(false);
    expect(isValidPattern('')).toBe(false);
  });

  it('leaves text a program coloured itself as it is', async () => {
    // vite: the URL in cyan, its port in bold; an address in plain text is coloured.
    const found = await matchesOf(
      '\x1b[36mhttp://127.0.0.1:\x1b[1m4186\x1b[22m/\x1b[39m on 10.0.0.1 \x1b[1mERROR\x1b[0m',
    );
    expect(found.map((m) => m.text)).toEqual(['10.0.0.1', 'ERROR']);
  });

  it('colours where the text is, past wide characters', async () => {
    const found = await matchesOf('日本 🚀 ERROR 10.0.0.1');
    expect(found.map((m) => m.text).sort()).toEqual(['10.0.0.1', 'ERROR']);
  });

  it('colours text a program coloured with the user’s own rules', async () => {
    const own = compileRules([{ pattern: 'vite', color: '#123456', caseSensitive: false }]);
    const found = await matchesOf('\x1b[32mVITE\x1b[39m ready', own);
    expect(found).toEqual([{ text: 'VITE', color: '#123456' }]);
  });

  it('colours UUIDs and MAC addresses whole, not as hashes or IPv6 addresses', async () => {
    expect(await matchesOf('id 123e4567-e89b-12d3-a456-426614174000')).toEqual([
      { text: '123e4567-e89b-12d3-a456-426614174000', color: '#5fd6e3' },
    ]);
    expect(await matchesOf('ether 02:42:ac:11:00:02')).toEqual([
      { text: '02:42:ac:11:00:02', color: '#5fd6e3' },
    ]);
    // Each on its own still is one.
    expect(await matchesOf('commit 7f3a2c1 from fe80:0:0:0:1:2:3:4')).toEqual(
      expect.arrayContaining([
        { text: '7f3a2c1', color: '#f0a8e6' },
        { text: 'fe80:0:0:0:1:2:3:4', color: '#6f9cff' },
      ]),
    );
  });
});
