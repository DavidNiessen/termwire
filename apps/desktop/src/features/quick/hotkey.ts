// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The quick terminal's system-wide hotkey as the core stores it: modifiers in the order Ctrl,
 * Alt, Shift, Super, then the key's physical position (`KeyboardEvent.code`), e.g.
 * `Ctrl+Alt+Backquote`. Keyed by position, it stays the same key whatever the keyboard layout
 * (the key left of 1 is `Backquote` on a US and a German keyboard alike). The core checks it
 * again (`src-tauri/src/quick/hotkey.rs`); the checks here give feedback while recording.
 */
import type { HotkeyProblem } from '@/lib/ipc/bindings';

import { SHORTCUTS, sameBinding, type Keymap, type ShortcutId } from '../palette/shortcuts';

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((c) => `Key${c}`);
const DIGITS = '0123456789'.split('').map((d) => `Digit${d}`);
const FUNCTION_KEYS = Array.from({ length: 24 }, (_, i) => `F${String(i + 1)}`);
const NUMPAD = [
  ...'0123456789'.split('').map((d) => `Numpad${d}`),
  'NumpadAdd',
  'NumpadSubtract',
  'NumpadMultiply',
  'NumpadDivide',
  'NumpadDecimal',
  'NumpadEnter',
];

/** What a key's position shows on a US keyboard, for the app's own key bindings and labels. */
const PUNCTUATION: Record<string, string> = {
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
};

/** Other keys, with the names the app's key bindings give them. */
const NAMED: Record<string, string> = {
  Space: 'Space',
  Enter: 'Enter',
  Tab: 'Tab',
  Escape: 'Esc',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Pause: 'Pause',
  ScrollLock: 'ScrollLock',
};

/** The keys a hotkey can use (those the core can register). */
export const HOTKEY_KEYS: ReadonlySet<string> = new Set([
  ...LETTERS,
  ...DIGITS,
  ...FUNCTION_KEYS,
  ...NUMPAD,
  ...Object.keys(PUNCTUATION),
  ...Object.keys(NAMED),
]);

const MODIFIER_KEYS = new Set(['Control', 'Meta', 'Alt', 'Shift', 'OS', 'AltGraph', 'CapsLock']);

const RESERVED_APPLE = [
  'Super+KeyC',
  'Super+KeyV',
  'Super+KeyX',
  'Super+KeyZ',
  'Super+KeyA',
  'Super+KeyQ',
  'Super+Tab',
  'Super+Shift+Tab',
];
const RESERVED_OTHER = [
  'Ctrl+KeyC',
  'Ctrl+KeyV',
  'Ctrl+KeyX',
  'Ctrl+KeyZ',
  'Ctrl+KeyA',
  'Alt+Tab',
  'Alt+Shift+Tab',
  'Alt+F4',
  'Ctrl+Alt+Delete',
  'Super+KeyL',
];

/** A hotkey taken apart. */
export interface HotkeyParts {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  super: boolean;
  /** The key's code (`KeyT`, `Backquote`, `F12`…). */
  key: string;
}

/** The text form of `parts`. */
export function hotkeyText(parts: HotkeyParts): string {
  return [
    parts.ctrl ? 'Ctrl' : null,
    parts.alt ? 'Alt' : null,
    parts.shift ? 'Shift' : null,
    parts.super ? 'Super' : null,
    parts.key,
  ]
    .filter(Boolean)
    .join('+');
}

/** Takes a hotkey apart; `null` if it is not well formed. */
export function parseHotkey(text: string): HotkeyParts | null {
  const parts = text.split('+').map((p) => p.trim());
  const key = parts.pop();
  if (!key) return null;
  const out: HotkeyParts = { ctrl: false, alt: false, shift: false, super: false, key };
  for (const p of parts) {
    const m = p.toLowerCase();
    if (m !== 'ctrl' && m !== 'alt' && m !== 'shift' && m !== 'super') return null;
    if (out[m]) return null;
    out[m] = true;
  }
  return out;
}

/**
 * The hotkey a key press records: `null` while only modifiers are down. Keys outside
 * {@link HOTKEY_KEYS} are recorded too, for {@link checkHotkey} to say why they cannot be used.
 */
export function hotkeyFromEvent(
  e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>,
): string | null {
  if (
    MODIFIER_KEYS.has(e.key) ||
    !e.code ||
    /^(Control|Meta|Alt|Shift|OS)(Left|Right)?$/.test(e.code)
  )
    return null;
  return hotkeyText({
    ctrl: e.ctrlKey,
    alt: e.altKey,
    shift: e.shiftKey,
    super: e.metaKey,
    key: e.code,
  });
}

/** Why `text` cannot be the quick terminal's hotkey (`apple`: on macOS), or `null`. */
export function checkHotkey(text: string, apple: boolean): HotkeyProblem | null {
  if (text.length > 64) return 'invalid';
  const parts = parseHotkey(text);
  if (!parts) return 'invalid';
  if (!HOTKEY_KEYS.has(parts.key)) return 'unsupportedKey';
  const fn = /^F([1-9]|1\d|2[0-4])$/.test(parts.key);
  if (!parts.ctrl && !parts.alt && !parts.super && !fn) return 'needsModifier';
  if ((apple ? RESERVED_APPLE : RESERVED_OTHER).includes(hotkeyText(parts))) return 'reserved';
  return null;
}

/** The key's label: its letter, digit or sign (as on a US keyboard) or its name. */
export function keyLabel(code: string): string {
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) {
    const rest = code.slice(6);
    const signs: Record<string, string> = {
      Add: '+',
      Subtract: '−',
      Multiply: '×',
      Divide: '÷',
      Decimal: '.',
      Enter: 'Enter',
    };
    return `Num ${signs[rest] ?? rest}`;
  }
  const arrows: Record<string, string> = {
    ArrowUp: '↑',
    ArrowDown: '↓',
    ArrowLeft: '←',
    ArrowRight: '→',
  };
  return PUNCTUATION[code] ?? arrows[code] ?? NAMED[code] ?? code;
}

/**
 * The key caps of a hotkey, in the platform's order and names: ⌃⌥⇧⌘ on macOS, Ctrl, Alt,
 * Shift and Win (Super on Linux) elsewhere.
 */
export function hotkeyCaps(text: string, platform: 'macos' | 'windows' | 'linux'): string[] {
  const parts = parseHotkey(text);
  if (!parts) return [text];
  const apple = platform === 'macos';
  const caps: string[] = [];
  if (parts.ctrl) caps.push(apple ? '⌃' : 'Ctrl');
  if (parts.alt) caps.push(apple ? '⌥' : 'Alt');
  if (parts.shift) caps.push(apple ? '⇧' : 'Shift');
  if (parts.super) caps.push(apple ? '⌘' : platform === 'windows' ? 'Win' : 'Super');
  caps.push(keyLabel(parts.key));
  return caps;
}

/**
 * The hotkey as one of the app's own key bindings (`Mod+Shift+P`), to compare it with them;
 * `null` if no in-app binding can be the same (the Windows or Super key elsewhere than macOS).
 */
export function asAppBinding(text: string, apple: boolean): string | null {
  const parts = parseHotkey(text);
  if (!parts) return null;
  if (!apple && parts.super) return null;
  const mods: string[] = [];
  if (apple ? parts.super : parts.ctrl) mods.push('Mod');
  if (apple && parts.ctrl) mods.push('Ctrl');
  if (parts.alt) mods.push('Alt');
  if (parts.shift) mods.push('Shift');
  const key = parts.key.startsWith('Key')
    ? parts.key.slice(3)
    : parts.key.startsWith('Digit')
      ? parts.key.slice(5)
      : (PUNCTUATION[parts.key] ?? NAMED[parts.key] ?? parts.key);
  return [...mods, key].join('+');
}

/**
 * The app's own shortcuts on the same keys: while the quick terminal's hotkey is registered,
 * the system takes those keys before Termwire's windows see them.
 */
export function shadowedShortcuts(text: string, keymap: Keymap, apple: boolean): ShortcutId[] {
  const binding = asAppBinding(text, apple);
  if (!binding) return [];
  // Compared as keys, not as text: `Mod+Space` and `Ctrl+Space` are the same keys outside Apple
  // platforms.
  return SHORTCUTS.filter((s) => keymap[s.id].some((k) => sameBinding(k, binding, apple))).map(
    (s) => s.id,
  );
}
