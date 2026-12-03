// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { SHORTCUTS, buildKeymap } from '../palette/shortcuts';
import { bindingIsShellKey, programKeeps } from './shellKeys';

function key(
  k: string,
  code: string,
  mods: Partial<Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>> = {},
): KeyboardEvent {
  return new KeyboardEvent('keydown', { key: k, code, ...mods });
}

const ctrl = (k: string) => key(k, `Key${k.toUpperCase()}`, { ctrlKey: true });
const shell = { apple: false, fullScreen: false, posix: true };

describe('shell keys', () => {
  it('leaves a POSIX shell its editing keys', () => {
    for (const k of ['k', 't', 'u', 'a', 'e', 'j', 'y'])
      expect(programKeeps(ctrl(k), shell), k).toBe(true);
    // Ctrl+W closes the tab there too (Ctrl+Backspace deletes a word).
    expect(programKeeps(ctrl('w'), shell)).toBe(false);
    expect(programKeeps(key('b', 'KeyB', { altKey: true }), shell)).toBe(true);
    expect(programKeeps(key('.', 'Period', { altKey: true }), shell)).toBe(true);
    expect(programKeeps(key('Backspace', 'Backspace', { altKey: true }), shell)).toBe(true);
    // App keys: with Shift, ⌘, digits, punctuation, function and arrow keys.
    expect(programKeeps(key('T', 'KeyT', { ctrlKey: true, shiftKey: true }), shell)).toBe(false);
    expect(programKeeps(key('1', 'Digit1', { ctrlKey: true }), shell)).toBe(false);
    expect(programKeeps(key(',', 'Comma', { ctrlKey: true }), shell)).toBe(false);
    expect(programKeeps(key('.', 'Period', { ctrlKey: true }), shell)).toBe(false);
    expect(programKeeps(key('Tab', 'Tab', { ctrlKey: true }), shell)).toBe(false);
    expect(programKeeps(key('ArrowLeft', 'ArrowLeft', { altKey: true }), shell)).toBe(false);
    expect(programKeeps(key('1', 'Digit1', { altKey: true }), shell)).toBe(false);
  });

  it('gives a full-screen program every control and Alt key', () => {
    const full = { ...shell, fullScreen: true };
    for (const k of ['f', 'b', 'g', 'o', 'q', 'v', 'z'])
      expect(programKeeps(ctrl(k), full), k).toBe(true);
    expect(programKeeps(key('[', 'BracketLeft', { ctrlKey: true }), full)).toBe(true);
    expect(programKeeps(key(' ', 'Space', { ctrlKey: true }), full)).toBe(true);
    expect(programKeeps(key('x', 'KeyX', { altKey: true }), full)).toBe(true);
    expect(programKeeps(key('F', 'KeyF', { ctrlKey: true, shiftKey: true }), full)).toBe(false);
    // PowerShell or cmd in full screen (an editor started there) too.
    expect(programKeeps(ctrl('w'), { ...full, posix: false })).toBe(true);
  });

  it('leaves PowerShell and cmd keys to the app, and ⌘ keys everywhere on Apple', () => {
    const ps = { ...shell, posix: false };
    expect(programKeeps(ctrl('w'), ps)).toBe(false);
    expect(programKeeps(ctrl('k'), ps)).toBe(false);
    expect(programKeeps(ctrl('t'), ps)).toBe(false);
    const mac = { apple: true, fullScreen: true, posix: true };
    expect(programKeeps(key('w', 'KeyW', { metaKey: true }), mac)).toBe(false);
  });

  it('reads bindings', () => {
    expect(bindingIsShellKey('Mod+W', false)).toBe(true);
    expect(bindingIsShellKey('Ctrl+Space', false)).toBe(true);
    expect(bindingIsShellKey('Alt+B', false)).toBe(true);
    expect(bindingIsShellKey('Mod+Shift+W', false)).toBe(false);
    expect(bindingIsShellKey('Mod+,', false)).toBe(false);
    expect(bindingIsShellKey('Alt+Left', false)).toBe(false);
    expect(bindingIsShellKey('Mod+W', true)).toBe(false);
  });

  it('keeps every app action reachable from a terminal', () => {
    // Each global action with a default key has one a shell or full-screen program does not
    // take, on every platform.
    for (const apple of [false, true]) {
      const keymap = buildKeymap(apple);
      for (const s of SHORTCUTS) {
        const keys = keymap[s.id];
        if (s.scope !== 'global' || keys.length === 0) continue;
        expect(
          keys.some((k) => !bindingIsShellKey(k, apple)),
          `${s.id} (${apple ? 'Apple' : 'other'}): ${keys.join(', ')}`,
        ).toBe(true);
      }
    }
  });
});
