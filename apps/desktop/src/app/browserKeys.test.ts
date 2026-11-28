// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { isBrowserShortcut } from './browserKeys';

const key = (
  k: string,
  mods: Partial<Record<'ctrl' | 'shift' | 'alt' | 'meta', boolean>> = {},
) => ({
  key: k,
  code: '',
  ctrlKey: mods.ctrl ?? false,
  shiftKey: mods.shift ?? false,
  altKey: mods.alt ?? false,
  metaKey: mods.meta ?? false,
});

describe('browser shortcuts', () => {
  it('catches reload, print, find, developer tools and navigation', () => {
    expect(isBrowserShortcut(key('r', { ctrl: true }))).toBe(true);
    expect(isBrowserShortcut(key('R', { ctrl: true, shift: true }))).toBe(true);
    expect(isBrowserShortcut(key('F5'))).toBe(true);
    expect(isBrowserShortcut(key('p', { meta: true }))).toBe(true);
    expect(isBrowserShortcut(key('I', { ctrl: true, shift: true }))).toBe(true);
    expect(isBrowserShortcut(key('ArrowLeft', { alt: true }))).toBe(true);
    expect(isBrowserShortcut(key('=', { ctrl: true }))).toBe(true);
  });

  it('leaves ordinary typing and app keys alone', () => {
    expect(isBrowserShortcut(key('r'))).toBe(false);
    expect(isBrowserShortcut(key('c', { ctrl: true }))).toBe(false);
    expect(isBrowserShortcut(key('v', { ctrl: true }))).toBe(false);
    expect(isBrowserShortcut(key('a', { ctrl: true }))).toBe(false);
    expect(isBrowserShortcut(key('k', { ctrl: true }))).toBe(false);
    expect(isBrowserShortcut(key('ArrowLeft'))).toBe(false);
  });
});
