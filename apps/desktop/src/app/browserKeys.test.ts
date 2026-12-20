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

/** Outside Apple platforms. */
const off = (k: ReturnType<typeof key>) => isBrowserShortcut(k, false);
/** On Apple platforms. */
const mac = (k: ReturnType<typeof key>) => isBrowserShortcut(k, true);

describe('browser shortcuts', () => {
  it('catches reload, print, find, developer tools and navigation', () => {
    expect(off(key('r', { ctrl: true }))).toBe(true);
    expect(off(key('R', { ctrl: true, shift: true }))).toBe(true);
    expect(off(key('F5'))).toBe(true);
    expect(off(key('p', { meta: true }))).toBe(true);
    expect(off(key('I', { ctrl: true, shift: true }))).toBe(true);
    expect(off(key('ArrowLeft', { alt: true }))).toBe(true);
    expect(off(key('=', { ctrl: true }))).toBe(true);
  });

  it('leaves ordinary typing and app keys alone', () => {
    expect(off(key('r'))).toBe(false);
    expect(off(key('c', { ctrl: true }))).toBe(false);
    expect(off(key('v', { ctrl: true }))).toBe(false);
    expect(off(key('a', { ctrl: true }))).toBe(false);
    expect(off(key('k', { ctrl: true }))).toBe(false);
    expect(off(key('ArrowLeft'))).toBe(false);
  });

  it('only takes ⌘ shortcuts on Apple platforms, leaving Control and Option to text editing', () => {
    expect(mac(key('r', { meta: true }))).toBe(true);
    expect(mac(key('f', { meta: true }))).toBe(true);
    expect(mac(key('=', { meta: true }))).toBe(true);
    for (const k of ['f', 'p', 'd', 'h', 'o']) expect(mac(key(k, { ctrl: true }))).toBe(false);
    expect(mac(key('ArrowLeft', { alt: true }))).toBe(false);
    expect(mac(key('ArrowRight', { alt: true }))).toBe(false);
    expect(mac(key('Home', { alt: true }))).toBe(false);
    // Elsewhere Ctrl and Alt are the browser's.
    expect(off(key('f', { ctrl: true }))).toBe(true);
    expect(off(key('ArrowRight', { alt: true }))).toBe(true);
  });
});
