// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { clipboardKey } from './keys';

const key = (
  k: string,
  mods: Partial<Record<'ctrl' | 'shift' | 'alt' | 'meta', boolean>> = {},
) => ({
  type: 'keydown',
  key: k,
  code: `Key${k.toUpperCase()}`,
  ctrlKey: mods.ctrl ?? false,
  shiftKey: mods.shift ?? false,
  altKey: mods.alt ?? false,
  metaKey: mods.meta ?? false,
});

describe('clipboard keys', () => {
  it('copies with Ctrl+C only while text is selected (Windows, Linux)', () => {
    expect(clipboardKey(key('c', { ctrl: true }), false, true)).toBe('copy');
    // No selection: ^C goes to the shell.
    expect(clipboardKey(key('c', { ctrl: true }), false, false)).toBeNull();
    expect(clipboardKey(key('C', { ctrl: true, shift: true }), false, true)).toBe('copy');
    expect(clipboardKey(key('C', { ctrl: true, shift: true }), false, false)).toBeNull();
    // AltGr (Ctrl+Alt) types characters.
    expect(clipboardKey(key('c', { ctrl: true, alt: true }), false, true)).toBeNull();
    expect(clipboardKey({ ...key('c', { ctrl: true }), type: 'keyup' }, false, true)).toBeNull();
  });

  it('pastes with Ctrl+V and leaves Ctrl+Shift+V to its shortcut', () => {
    expect(clipboardKey(key('v', { ctrl: true }), false, false)).toBe('paste');
    expect(clipboardKey(key('V', { ctrl: true, shift: true }), false, false)).toBeNull();
    expect(clipboardKey(key('v'), false, false)).toBeNull();
  });

  it('follows the physical key on other alphabets', () => {
    expect(clipboardKey({ ...key('с', { ctrl: true }), code: 'KeyC' }, false, true)).toBe('copy');
  });

  it('keeps macOS as it is: ⌘C copies, ⌃C always interrupts', () => {
    expect(clipboardKey(key('c', { meta: true }), true, true)).toBe('copy');
    expect(clipboardKey(key('c', { meta: true }), true, false)).toBeNull();
    expect(clipboardKey(key('c', { ctrl: true }), true, true)).toBeNull();
    expect(clipboardKey(key('C', { ctrl: true, shift: true }), true, true)).toBe('copy');
    // ⌘V is the browser's own paste.
    expect(clipboardKey(key('v', { meta: true }), true, false)).toBeNull();
    expect(clipboardKey(key('v', { ctrl: true }), true, false)).toBeNull();
  });
});
