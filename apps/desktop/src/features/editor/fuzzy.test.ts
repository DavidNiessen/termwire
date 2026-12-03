// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { fuzzyFilter, fuzzyMatch, parseLineSuffix } from './fuzzy';

describe('fuzzy matching', () => {
  it('needs the characters in order', () => {
    expect(fuzzyMatch('abc', 'a/b/c.ts')).not.toBeNull();
    expect(fuzzyMatch('cba', 'a/b/c.ts')).toBeNull();
    expect(fuzzyMatch('', 'x')?.score).toBe(0);
  });

  it('ranks file names and runs first', () => {
    const files = [
      'src/app/TitleBar.tsx',
      'src/features/terminal/blocks.ts',
      'docs/tab.md',
      'tb.ts',
    ];
    const ranked = fuzzyFilter('tb', files, (f) => f).map((r) => r.item);
    expect(ranked[0]).toBe('tb.ts');
    expect(ranked).toContain('src/app/TitleBar.tsx');
    const names = fuzzyFilter('blocks', files, (f) => f).map((r) => r.item);
    expect(names[0]).toBe('src/features/terminal/blocks.ts');
  });

  it('returns match positions', () => {
    expect(fuzzyMatch('ts', 'a.ts')?.positions).toEqual([2, 3]);
  });

  it('reads line suffixes', () => {
    expect(parseLineSuffix('src/a.ts:12')).toEqual({ path: 'src/a.ts', line: 12 });
    expect(parseLineSuffix('a.ts:3:7')).toEqual({ path: 'a.ts', line: 3, column: 7 });
    expect(parseLineSuffix('plain')).toEqual({ path: 'plain' });
  });
});
