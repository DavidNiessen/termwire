// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { baseName, isSameOrInside, joinPath, parentDir, samePath } from './paths';

describe('file browser paths', () => {
  it('compares POSIX paths component-wise and case-sensitively', () => {
    expect(isSameOrInside('/srv/app', '/srv/app')).toBe(true);
    expect(isSameOrInside('/srv/app', '/srv/app/logs/a')).toBe(true);
    expect(isSameOrInside('/srv/app/', '/srv/app')).toBe(true);
    expect(isSameOrInside('/', '/srv')).toBe(true);
    expect(isSameOrInside('/srv/app', '/srv/application')).toBe(false);
    expect(isSameOrInside('/srv/app', '/srv')).toBe(false);
    expect(isSameOrInside('/srv/App', '/srv/app')).toBe(false);
  });

  it('compares Windows paths case-insensitively, with either separator and verbatim prefixes', () => {
    expect(isSameOrInside('C:\\Users\\Me', 'c:\\users\\me\\Docs')).toBe(true);
    expect(isSameOrInside('\\\\?\\C:\\Users\\Me', 'C:/Users/Me/x')).toBe(true);
    expect(isSameOrInside('C:\\Users\\Me', 'C:\\Users\\Meg')).toBe(false);
    expect(samePath('C:\\Data\\', 'c:\\data')).toBe(true);
  });

  it('splits names and parents', () => {
    expect(baseName('/a/b.txt')).toBe('b.txt');
    expect(baseName('/a/dir/')).toBe('dir');
    expect(baseName('C:\\Users\\me\\report.pdf')).toBe('report.pdf');
    expect(parentDir('/a/b')).toBe('/a');
    expect(parentDir('/a')).toBe('/');
    expect(parentDir('/')).toBeNull();
    expect(parentDir('C:\\a\\b')).toBe('C:\\a');
    expect(parentDir('C:\\a')).toBe('C:\\');
    expect(parentDir('C:\\')).toBeNull();
  });

  it('joins with the directory separator', () => {
    expect(joinPath('/a', 'b')).toBe('/a/b');
    expect(joinPath('/', 'b')).toBe('/b');
    expect(joinPath('C:\\a', 'b')).toBe('C:\\a\\b');
    expect(joinPath('C:\\', 'b')).toBe('C:\\b');
  });
});
