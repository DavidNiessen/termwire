// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { cellWidth, clipboardKey, editorKey, nextWordStart, prevWordStart } from './keys';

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

describe('text-editor keys', () => {
  const ctx = (line: string | null, cursor = line?.length ?? 0, posix = true) => ({
    fullScreen: false,
    input: line === null ? null : { line, cursor },
    posix,
  });
  const press = (k: string, mods: Partial<Record<'ctrl' | 'shift' | 'alt' | 'meta', boolean>>) => ({
    ...key(k, mods),
    code: k.length === 1 ? `Key${k.toUpperCase()}` : k,
  });

  it('finds word boundaries like a text field', () => {
    expect(prevWordStart('git commit -m', 13)).toBe(12);
    expect(prevWordStart('git commit  ', 12)).toBe(4);
    expect(prevWordStart('cd C:\\Users\\me', 14)).toBe(12);
    expect(nextWordStart('git commit -m', 0)).toBe(4);
    expect(nextWordStart('git commit -m', 4)).toBe(11);
    expect(nextWordStart('ab', 2)).toBe(2);
  });

  it('selects everything with Ctrl+A, except in full-screen programs', () => {
    expect(editorKey(press('a', { ctrl: true }), ctx(null))).toEqual({ selectAll: true });
    expect(editorKey(press('a', { ctrl: true }), { ...ctx(null), fullScreen: true })).toBeNull();
    expect(editorKey(press('a', {}), ctx(null))).toBeNull();
  });

  it('turns word keys into plain keys when the line is known', () => {
    expect(editorKey(press('Backspace', { ctrl: true }), ctx('echo hello'))).toEqual({
      send: '\x7f'.repeat(5),
    });
    expect(editorKey(press('Delete', { ctrl: true }), ctx('echo hello', 0, false))).toEqual({
      send: '\x1b[3~'.repeat(5),
    });
    expect(editorKey(press('ArrowLeft', { ctrl: true }), ctx('dir C:\\', 7, false))).toEqual({
      send: '\x1b[D'.repeat(2),
    });
    // Characters, not UTF-16 units.
    expect(editorKey(press('Backspace', { ctrl: true }), ctx('echo 😀😀'))).toEqual({
      send: '\x7f\x7f',
    });
  });

  it('falls back to the POSIX word bindings without the line', () => {
    expect(editorKey(press('Backspace', { ctrl: true }), ctx(null))).toEqual({ send: '\x17' });
    expect(editorKey(press('ArrowRight', { ctrl: true }), ctx(null))).toEqual({ send: '\x1bf' });
    // cmd and PowerShell keep their own handling of the key.
    expect(editorKey(press('Backspace', { ctrl: true }), ctx(null, 0, false))).toBeNull();
    expect(editorKey(press('Backspace', { ctrl: true, alt: true }), ctx(null))).toBeNull();
  });
});

describe('cell width', () => {
  it('counts wide characters twice and combining marks not at all', () => {
    expect(cellWidth('ls -la')).toBe(6);
    expect(cellWidth('echo 日本')).toBe(9);
    expect(cellWidth('e\u0301')).toBe(1);
    expect(cellWidth('🚀')).toBe(2);
  });
});
