// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { buildKeymap } from '../palette/shortcuts';
import {
  asAppBinding,
  checkHotkey,
  hotkeyCaps,
  hotkeyFromEvent,
  parseHotkey,
  shadowedShortcuts,
} from './hotkey';

const press = (code: string, key: string, mods: Partial<KeyboardEvent> = {}) =>
  hotkeyFromEvent({
    code,
    key,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ...mods,
  });

describe('recording', () => {
  it('records the position of the key with its modifiers in a fixed order', () => {
    expect(press('Backquote', '`', { ctrlKey: true, altKey: true })).toBe('Ctrl+Alt+Backquote');
    // A German layout: the same key gives a dead key, the position is the same.
    expect(press('Backquote', 'Dead', { ctrlKey: true })).toBe('Ctrl+Backquote');
    expect(press('KeyT', 'T', { metaKey: true, shiftKey: true })).toBe('Shift+Super+KeyT');
    expect(press('F12', 'F12')).toBe('F12');
  });

  it('waits while only modifiers are down', () => {
    expect(press('ControlLeft', 'Control', { ctrlKey: true })).toBeNull();
    expect(press('MetaRight', 'Meta', { metaKey: true })).toBeNull();
    expect(press('AltRight', 'AltGraph')).toBeNull();
    expect(press('', 'Unidentified')).toBeNull();
  });
});

describe('checks', () => {
  it('accepts hotkeys with a modifier, and function keys alone', () => {
    expect(checkHotkey('Ctrl+Alt+Backquote', false)).toBeNull();
    expect(checkHotkey('Super+Space', false)).toBeNull();
    expect(checkHotkey('F12', true)).toBeNull();
    expect(checkHotkey('Shift+F24', false)).toBeNull();
    expect(checkHotkey('Alt+NumpadAdd', false)).toBeNull();
  });

  it('says why a hotkey cannot be used, like the core', () => {
    expect(checkHotkey('KeyT', false)).toBe('needsModifier');
    expect(checkHotkey('Shift+Space', false)).toBe('needsModifier');
    expect(checkHotkey('Ctrl+IntlBackslash', false)).toBe('unsupportedKey');
    expect(checkHotkey('Ctrl+F25', false)).toBe('unsupportedKey');
    expect(checkHotkey('Ctrl+Ctrl+KeyT', false)).toBe('invalid');
    expect(checkHotkey('KeyT+Ctrl', false)).toBe('invalid');
    expect(checkHotkey('', false)).toBe('invalid');
    expect(checkHotkey(`Ctrl+${'A'.repeat(70)}`, false)).toBe('invalid');
    expect(checkHotkey('Ctrl+KeyC', false)).toBe('reserved');
    expect(checkHotkey('Alt+Tab', false)).toBe('reserved');
    expect(checkHotkey('Super+KeyQ', true)).toBe('reserved');
    // Ctrl+C interrupts in a terminal on a Mac; copying is ⌘C there.
    expect(checkHotkey('Ctrl+KeyC', true)).toBeNull();
  });

  it('takes hotkeys apart', () => {
    expect(parseHotkey('Ctrl+Shift+F1')).toEqual({
      ctrl: true,
      alt: false,
      shift: true,
      super: false,
      key: 'F1',
    });
    expect(parseHotkey('Ctrl+')).toBeNull();
  });
});

describe('labels', () => {
  it('names the keys as each platform does', () => {
    expect(hotkeyCaps('Ctrl+Alt+Shift+Super+Backquote', 'macos')).toEqual([
      '⌃',
      '⌥',
      '⇧',
      '⌘',
      '`',
    ]);
    expect(hotkeyCaps('Super+KeyT', 'windows')).toEqual(['Win', 'T']);
    expect(hotkeyCaps('Super+ArrowDown', 'linux')).toEqual(['Super', '↓']);
    expect(hotkeyCaps('Alt+Numpad5', 'linux')).toEqual(['Alt', 'Num 5']);
    expect(hotkeyCaps('Ctrl+Digit1', 'windows')).toEqual(['Ctrl', '1']);
  });
});

describe('in-app shortcuts', () => {
  it('compares the hotkey with the app’s own key bindings', () => {
    expect(asAppBinding('Ctrl+Shift+KeyP', false)).toBe('Mod+Shift+P');
    expect(asAppBinding('Super+Shift+KeyP', true)).toBe('Mod+Shift+P');
    expect(asAppBinding('Ctrl+Super+KeyF', true)).toBe('Mod+Ctrl+F');
    expect(asAppBinding('Super+KeyT', false)).toBeNull();
    expect(asAppBinding('Alt+ArrowUp', false)).toBe('Alt+Up');
  });

  it('finds the shortcuts the hotkey takes away', () => {
    const keymap = buildKeymap(false);
    expect(keymap.palette).toContain('Mod+Shift+P');
    expect(shadowedShortcuts('Ctrl+Shift+KeyP', keymap, false)).toContain('palette');
    expect(shadowedShortcuts('Super+Shift+KeyP', buildKeymap(true), true)).toContain('palette');
    expect(shadowedShortcuts('Ctrl+Alt+Backquote', keymap, false)).toEqual([]);
  });

  it('finds bindings written with Ctrl as well as Mod', () => {
    // Show suggestions is `Ctrl+Space` on every platform: Windows' default hotkey takes it.
    const keymap = buildKeymap(false);
    expect(shadowedShortcuts('Ctrl+Space', keymap, false)).toContain('suggest');
    expect(shadowedShortcuts('Ctrl+Shift+Space', keymap, false)).not.toContain('suggest');
    // ⌃Space is not ⌘Space on a Mac.
    expect(shadowedShortcuts('Ctrl+Space', buildKeymap(true), true)).toContain('suggest');
    expect(shadowedShortcuts('Super+Space', buildKeymap(true), true)).not.toContain('suggest');
  });
});
