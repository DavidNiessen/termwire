// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { localPathKey, localPathOf } from './fileUri';

describe('localPathOf', () => {
  it('keeps POSIX paths, whatever system the user agent names', () => {
    expect(localPathOf({ authority: '', path: '/home/you/src/main.rs' })).toBe(
      '/home/you/src/main.rs',
    );
    expect(localPathOf({ authority: '', path: '/' })).toBe('/');
  });

  it('gives Windows paths for drives and UNC hosts', () => {
    expect(localPathOf({ authority: '', path: '/C:/Users/you/a.kt' })).toBe('C:\\Users\\you\\a.kt');
    expect(localPathOf({ authority: '', path: '/c:/Users/you/a.kt' })).toBe('C:\\Users\\you\\a.kt');
    expect(localPathOf({ authority: '', path: '/d:' })).toBe('D:\\');
    expect(localPathOf({ authority: 'server', path: '/share/a.txt' })).toBe(
      '\\\\server\\share\\a.txt',
    );
  });
});

describe('localPathKey', () => {
  it('compares Windows paths without case and slash direction', () => {
    const key = localPathKey('C:\\proj\\a.ts');
    expect(localPathKey('c:\\proj\\a.ts')).toBe(key);
    expect(localPathKey('c:/Proj/A.ts')).toBe(key);
    expect(localPathKey('\\\\Server\\Share\\a.txt')).toBe(localPathKey('\\\\server\\share\\A.TXT'));
  });

  it('keeps POSIX paths as they are', () => {
    expect(localPathKey('/home/you/A.ts')).toBe('/home/you/A.ts');
    expect(localPathKey('/home/you/a.ts')).not.toBe(localPathKey('/home/you/A.ts'));
  });
});
