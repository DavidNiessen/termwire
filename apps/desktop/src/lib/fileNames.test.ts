// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

describe('source file names', () => {
  it('differ by more than case (Windows and macOS file systems ignore it)', () => {
    const files = Object.keys(import.meta.glob('/src/**/*.{ts,tsx,css,json}'));
    // `./Foo` and `./foo` would be one module there: compare without the extension too.
    const seen = new Map<string, string>();
    const clashes: string[] = [];
    for (const f of files) {
      const key = f.replace(/\.(tsx?|css|json)$/, '').toLowerCase();
      const other = seen.get(key);
      if (other) clashes.push(`${other} ~ ${f}`);
      else seen.set(key, f);
    }
    expect(clashes).toEqual([]);
  });
});
