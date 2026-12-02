// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import {
  indexOfBytes,
  inspectBytes,
  patched,
  redone,
  searchBytes,
  undone,
  withEdits,
  type HexSession,
} from './hexEdits';

const empty: HexSession = { bytes: new Map(), steps: [], at: 0, version: '1:1' };

describe('hex edits', () => {
  it('applies, undoes and redoes byte edits', () => {
    let s = withEdits(empty, [[2, 0xaa]]);
    s = withEdits(s, [
      [2, 0xbb],
      [3, 0x1ff],
    ]);
    expect([...s.bytes]).toEqual([
      [2, 0xbb],
      [3, 0xff],
    ]);
    s = undone(s);
    expect([...s.bytes]).toEqual([[2, 0xbb]]);
    s = undone(s);
    expect([...s.bytes]).toEqual([[2, 0xaa]]);
    s = undone(s);
    expect(s.bytes.size).toBe(0);
    expect(undone(s)).toBe(s);
    s = redone(redone(s));
    expect([...s.bytes]).toEqual([[2, 0xbb]]);
    // A new edit drops what could be redone.
    s = withEdits(s, [[0, 1]]);
    expect(s.steps).toHaveLength(3);
    expect(redone(s)).toBe(s);
  });

  it('patches a range read from the file', () => {
    const bytes = new Map([
      [9, 1],
      [11, 2],
      [20, 3],
    ]);
    const data = new Uint8Array([0, 0, 0, 0]);
    expect([...patched(data, 9, bytes)]).toEqual([1, 0, 2, 0]);
    expect([...data]).toEqual([0, 0, 0, 0]);
    expect(patched(data, 0, new Map())).toBe(data);
  });

  it('parses search queries', () => {
    expect([...(searchBytes('de ad:BE-ef', true) ?? [])]).toEqual([0xde, 0xad, 0xbe, 0xef]);
    expect([...(searchBytes('0x7f45', true) ?? [])]).toEqual([0x7f, 0x45]);
    expect(searchBytes('abc', true)).toBeNull();
    expect(searchBytes('zz', true)).toBeNull();
    expect([...(searchBytes('hé', false) ?? [])]).toEqual([0x68, 0xc3, 0xa9]);
    expect(searchBytes('', false)).toBeNull();
  });

  it('finds bytes', () => {
    const hay = new Uint8Array([1, 2, 3, 1, 2, 4, 1, 2]);
    expect(indexOfBytes(hay, new Uint8Array([1, 2, 4]))).toBe(3);
    expect(indexOfBytes(hay, new Uint8Array([1, 2]), 1)).toBe(3);
    expect(indexOfBytes(hay, new Uint8Array([1, 2]), 4)).toBe(6);
    expect(indexOfBytes(hay, new Uint8Array([2, 9]))).toBe(-1);
    expect(indexOfBytes(hay, new Uint8Array([]))).toBe(-1);
  });

  it('reads the bytes at the cursor as numbers and text', () => {
    const v = (bytes: (number | null)[], le: boolean) =>
      Object.fromEntries(inspectBytes(bytes, le).map((i) => [i.label, i.value]));
    const le = v([0x01, 0x02, 0x03, 0x04, 0, 0, 0, 0x80], true);
    expect(le.uint16).toBe('513');
    expect(le.uint32).toBe('67305985');
    expect(le.int64).toBe('-9223372036787469823');
    expect(le.binary).toBe('00000001');
    const be = v([0xff, 0xfe, null], false);
    expect(be.int8).toBe('-1');
    expect(be.uint16).toBe('65534');
    expect(be.uint32).toBe('—');
    expect(v([0xc3, 0xa9], true)['utf-8']).toBe('é U+00E9');
    expect(v([0x41], true)['utf-8']).toBe('A U+0041');
    expect(v([0xa9], true)['utf-8']).toBe('·');
    expect(v([0x3f, 0x80, 0, 0], false).float32).toBe('1');
  });
});
