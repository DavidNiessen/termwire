// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { levelOf, splitLines } from './LogViewer';

const bytes = (s: string) => new TextEncoder().encode(s);

describe('log viewer', () => {
  it('splits complete lines and keeps the rest', () => {
    const { lines, sizes, rest } = splitLines(bytes('a\r\nbé\nunfinished'));
    expect(lines).toEqual(['a', 'bé']);
    expect(sizes).toEqual([3, 4]);
    expect(new TextDecoder().decode(rest)).toBe('unfinished');
    expect(splitLines(bytes('x\n')).rest.length).toBe(0);
  });

  it('spots errors and warnings', () => {
    expect(levelOf('2026-12-01 ERROR db timeout')).toBe('error');
    expect(levelOf('kernel panic - not syncing')).toBe('error');
    expect(levelOf('[warn] slow query')).toBe('warn');
    expect(levelOf('GET /errors 200')).toBeNull();
    expect(levelOf('all good')).toBeNull();
  });
});
