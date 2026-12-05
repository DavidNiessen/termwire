// SPDX-License-Identifier: GPL-3.0-or-later
/* eslint-disable no-control-regex */
import { describe, expect, it } from 'vitest';

import {
  byteKeys,
  commandParts,
  idKeys,
  KEY_SETS,
  outputKeys,
  parseKeys,
  stopKeys,
  textKeys,
  PUT_PART,
  type IntegrationKeys,
} from './integrationKeys';
import { NEWLINE_KEY } from './keys';

const { csi, f, ps } = KEY_SETS;

/** The half bytes the keys in `s` stand for (`null`: something in it is not a data key). */
function nibbles(keys: IntegrationKeys, s: string): number[] | null {
  const found = s.match(/\x1b\[[\d;]+~/g) ?? [];
  if (found.join('') !== s) return null;
  const out = found.map((k) => keys.data.indexOf(k));
  return out.every((n) => n >= 0) ? out : null;
}

describe('integration keys', () => {
  it('has keys of their own in each set: data keys for each half byte, and the others', () => {
    for (const keys of [csi, f, ps]) {
      expect(keys.data).toHaveLength(16);
      const all = [keys.take, keys.clear, keys.accept, keys.stop, keys.output, ...keys.data];
      const bound = all.filter((k) => k !== null);
      expect(new Set(bound).size).toBe(bound.length);
    }
    expect(csi.data[0]).toBe('\x1b[2440~');
    expect(csi.data[15]).toBe('\x1b[2455~');
    // Ctrl+Alt+F5 and Alt+Shift+F12; fish 4 and PowerShell share them.
    expect(ps.data[0]).toBe('\x1b[15;7~');
    expect(ps.data[15]).toBe('\x1b[24;4~');
    expect(f.data).toEqual(ps.data);
    expect(f.stop).toBe(ps.stop);
  });

  it('sends PowerShell only keys ConPTY turns into keys (it drops function keys after F12)', () => {
    // `CSI n ; m ~` codes conhost knows: Home, Insert, Delete, End, PgUp, PgDn, F5 to F12.
    const known = [1, 2, 3, 4, 5, 6, 15, 17, 18, 19, 20, 21, 23, 24];
    for (const key of [ps.take, ps.clear, ps.accept, ps.stop, ps.output ?? '', ...ps.data]) {
      expect(key).toMatch(/^\x1b\[\d+;\d~$/);
      expect(known).toContain(Number(/^\x1b\[(\d+);/.exec(key)?.[1]));
    }
  });

  it('takes the keys only from a report with the session’s nonce', () => {
    expect(parseKeys('n0nce;ps', 'n0nce')).toBe(ps);
    expect(parseKeys('n0nce;csi', 'n0nce')).toBe(csi);
    expect(parseKeys('n0nce;f', 'n0nce')).toBe(f);
    expect(parseKeys('other;ps', 'n0nce')).toBeNull();
    expect(parseKeys('n0nce;ps', null)).toBeNull();
    expect(parseKeys('n0nce;xterm', 'n0nce')).toBeNull();
    expect(parseKeys('n0nce;ps;x', 'n0nce')).toBeNull();
    expect(parseKeys('n0nce', 'n0nce')).toBeNull();
  });

  it('sends bytes high half first, and text as UTF-8', () => {
    expect(nibbles(csi, byteKeys(csi, new Uint8Array([0x1f, 0xa0])))).toEqual([1, 15, 10, 0]);
    // ☃ is E2 98 83 in UTF-8.
    expect(nibbles(ps, textKeys(ps, 'a☃'))).toEqual([6, 1, 14, 2, 9, 8, 8, 3]);
    // Only keys: nothing of the text itself is sent as characters.
    expect(textKeys(csi, 'rm -rf /\r')).not.toMatch(/[a-z/\r]/);
  });

  it('sends an id as 8 half bytes, most significant first', () => {
    expect(nibbles(csi, idKeys(csi, '4242') ?? '')).toEqual([0, 0, 0, 0, 1, 0, 9, 2]);
    expect(nibbles(ps, idKeys(ps, '2147483647') ?? '')).toEqual([7, 15, 15, 15, 15, 15, 15, 15]);
    expect(idKeys(csi, '2147483648')).toBeNull();
    expect(idKeys(csi, '12a')).toBeNull();
    expect(idKeys(csi, '')).toBeNull();
  });

  it('stops a job with its id and the signal after the stop key', () => {
    // 4242 is 0x1092; the signal is 0 (INT), 1 (TERM) or 2 (KILL).
    const sent = stopKeys(csi, '4242', 'INT') ?? '';
    expect(sent.startsWith(csi.stop)).toBe(true);
    expect(nibbles(csi, sent.slice(csi.stop.length))).toEqual([0, 0, 0, 0, 1, 0, 9, 2, 0]);
    const kill = stopKeys(ps, '3', 'KILL') ?? '';
    expect(kill.startsWith(ps.stop)).toBe(true);
    expect(nibbles(ps, kill.slice(ps.stop.length))).toEqual([0, 0, 0, 0, 0, 0, 0, 3, 2]);
    // No shell has such an id: nothing is sent.
    expect(stopKeys(csi, '4294967295', 'INT')).toBeNull();
  });

  it('asks for what a job wrote only where the shell keeps it', () => {
    const sent = outputKeys(ps, '3') ?? '';
    expect(sent.startsWith(ps.output ?? 'none')).toBe(true);
    expect(nibbles(ps, sent.slice((ps.output ?? '').length))).toEqual([0, 0, 0, 0, 0, 0, 0, 3]);
    expect(outputKeys(csi, '3')).toBeNull();
    expect(outputKeys(f, '3')).toBeNull();
  });

  it('sends a command pasted, typed or as data keys, between the keys that empty and run the line', () => {
    expect(commandParts(csi, 'ls\npwd', true)).toEqual([
      `${csi.clear}\x1b[200~ls\npwd\x1b[201~${csi.accept}`,
    ]);
    expect(commandParts(csi, 'ls\npwd', false)).toEqual([
      `${csi.clear}ls${NEWLINE_KEY}pwd${csi.accept}`,
    ]);
    expect(commandParts(f, 'ls', true)).toEqual([`${f.clear}\x1b[200~ls\x1b[201~${f.accept}`]);
    // PowerShell's editor has no bracketed paste: data keys, whatever the terminal's mode, its
    // length in bytes first.
    const [sent = '', ...more] = commandParts(ps, 'ls', true);
    expect(more).toEqual([]);
    expect(nibbles(ps, sent.slice(ps.clear.length, -ps.accept.length))).toEqual([
      0, 0, 0, 0, 0, 0, 0, 2, 6, 12, 7, 3,
    ]);
    expect(sent.startsWith(ps.clear) && sent.endsWith(ps.accept)).toBe(true);
    expect(
      nibbles(ps, (commandParts(ps, '', false)[0] ?? '').slice(ps.clear.length, -ps.accept.length)),
    ).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it('sends a long command in parts each under the 1024 bytes .NET reads at a time', () => {
    const text = `Write-Output "${'é'.repeat(100)}"`;
    const parts = commandParts(ps, text, false);
    const bytes = new TextEncoder().encode(text).length;
    // 8 half bytes of length, 2 per byte: 416 data keys in parts of 128.
    expect(parts).toHaveLength(Math.ceil((8 + 2 * bytes) / PUT_PART));
    for (const part of parts) expect(part.length).toBeLessThan(1024);
    expect(parts[0]?.startsWith(ps.clear)).toBe(true);
    expect(parts.at(-1)?.endsWith(ps.accept)).toBe(true);
    // Whole parts in between: no key cut, nothing but data keys.
    const body = parts.join('').slice(ps.clear.length, -ps.accept.length);
    expect(nibbles(ps, body)).toHaveLength(8 + 2 * bytes);
    for (const part of parts.slice(1, -1)) expect(nibbles(ps, part)).toHaveLength(PUT_PART);
    // Exactly whole parts: the key that runs the command goes on its own, after the last is
    // acknowledged.
    const even = 'x'.repeat((PUT_PART * 2 - 8) / 2);
    const evenParts = commandParts(ps, even, false);
    expect(evenParts).toHaveLength(3);
    expect(evenParts[2]).toBe(ps.accept);
  });
});
