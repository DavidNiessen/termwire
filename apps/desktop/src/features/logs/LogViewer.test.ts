// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { applyEvent, parseSize } from './LogViewer';

function fakeTerm() {
  const calls: string[] = [];
  return {
    calls,
    term: {
      write: (data: string | Uint8Array) => {
        calls.push(`write ${String(data)}`);
      },
      resize: (cols: number, rows: number) => {
        calls.push(`resize ${String(cols)}x${String(rows)}`);
      },
    },
  };
}

describe('applyEvent', () => {
  it('writes output and resizes as the session did', () => {
    const { term, calls } = fakeTerm();
    for (const e of [
      { time: 0, kind: 'o', data: 'a' },
      { time: 1, kind: 'r', data: '120x30' },
      { time: 1, kind: 'o', data: 'b' },
      { time: 2, kind: 'i', data: 'typed' },
      { time: 2, kind: 'm', data: 'marker' },
    ]) {
      applyEvent(term, e);
    }
    expect(calls).toEqual(['write a', 'resize 120x30', 'write b']);
  });

  it('ignores resizes it cannot read', () => {
    const { term, calls } = fakeTerm();
    for (const data of ['0x30', '120x', 'wide', '99999x1'])
      applyEvent(term, { time: 0, kind: 'r', data });
    expect(calls).toEqual([]);
  });
});

describe('parseSize', () => {
  it('reads COLSxROWS', () => {
    expect(parseSize('80x24')).toEqual({ cols: 80, rows: 24 });
    expect(parseSize(' 132x50 ')).toEqual({ cols: 132, rows: 50 });
    expect(parseSize('80X24')).toBeNull();
  });
});
