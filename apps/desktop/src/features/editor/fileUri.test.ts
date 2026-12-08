// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { localPathOf } from './fileUri';

describe('localPathOf', () => {
  it('keeps POSIX paths, whatever system the user agent names', () => {
    expect(localPathOf({ authority: '', path: '/home/you/src/main.rs' })).toBe(
      '/home/you/src/main.rs',
    );
    expect(localPathOf({ authority: '', path: '/' })).toBe('/');
  });

  it('gives Windows paths for drives and UNC hosts', () => {
    expect(localPathOf({ authority: '', path: '/C:/Users/you/a.kt' })).toBe('c:\\Users\\you\\a.kt');
    expect(localPathOf({ authority: '', path: '/d:' })).toBe('d:\\');
    expect(localPathOf({ authority: 'server', path: '/share/a.txt' })).toBe(
      '\\\\server\\share\\a.txt',
    );
  });
});
