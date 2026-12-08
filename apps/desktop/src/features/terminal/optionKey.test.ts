// SPDX-License-Identifier: GPL-3.0-or-later
import { afterEach, describe, expect, it } from 'vitest';

import { heldOptionKeys, optionIsMeta, type OptionKey } from './optionKey';

const option = (key: string, mods: { ctrl?: boolean; meta?: boolean } = {}) => ({
  key,
  altKey: true,
  ctrlKey: mods.ctrl ?? false,
  metaKey: mods.meta ?? false,
});
const none = new Set<string>();

describe('optionIsMeta', () => {
  it('types what a layout puts on Option when it is ASCII or a dead key (auto)', () => {
    // German: | is Option+7, @ Option+L, [ ] { } \ on Option too; ~ is a dead key (Option+N).
    for (const k of ['|', '@', '[', ']', '{', '}', '\\', '~', 'Dead'])
      expect(optionIsMeta(option(k), 'auto', none)).toBe(false);
  });

  it('is Meta when Option types something no shell wants (auto)', () => {
    // US: Option+B is ∫, Option+F ƒ, Option+D ∂, Option+Space a no-break space.
    for (const k of ['∫', 'ƒ', '∂', ' ', 'Backspace', 'ArrowLeft'])
      expect(optionIsMeta(option(k), 'auto', none)).toBe(true);
    // With Control it is a combination, whatever it would type.
    expect(optionIsMeta(option('|', { ctrl: true }), 'auto', none)).toBe(true);
  });

  it('follows the chosen mode', () => {
    expect(optionIsMeta(option('∫'), 'characters', none)).toBe(false);
    expect(optionIsMeta(option('|'), 'meta', none)).toBe(true);
    const left = new Set(['AltLeft']);
    const right = new Set(['AltRight']);
    expect(optionIsMeta(option('|'), 'left', left)).toBe(true);
    expect(optionIsMeta(option('|'), 'left', right)).toBe(false);
    expect(optionIsMeta(option('|'), 'right', right)).toBe(true);
    expect(optionIsMeta(option('|'), 'right', left)).toBe(false);
  });

  it('types with a mode this build does not know', () => {
    expect(optionIsMeta(option('∫'), 'later' as OptionKey, none)).toBe(false);
  });

  it('is never Meta without Option, or with ⌘', () => {
    expect(optionIsMeta({ ...option('b'), altKey: false }, 'meta', none)).toBe(false);
    expect(optionIsMeta(option('b', { meta: true }), 'meta', none)).toBe(false);
  });
});

describe('heldOptionKeys', () => {
  const press = (type: 'keydown' | 'keyup', code: string, altKey: boolean) =>
    window.dispatchEvent(
      new KeyboardEvent(type, { code, key: code.startsWith('Alt') ? 'Alt' : code, altKey }),
    );
  afterEach(() => window.dispatchEvent(new Event('blur')));

  it('knows which Option keys are down', () => {
    const held = heldOptionKeys();
    press('keydown', 'AltRight', true);
    expect([...held]).toEqual(['AltRight']);
    press('keydown', 'AltLeft', true);
    press('keyup', 'AltRight', true);
    expect([...held]).toEqual(['AltLeft']);
    press('keyup', 'AltLeft', false);
    expect(held.size).toBe(0);
  });

  it('forgets them when the window loses the keyboard or a key comes without Option', () => {
    const held = heldOptionKeys();
    press('keydown', 'AltLeft', true);
    window.dispatchEvent(new Event('blur'));
    expect(held.size).toBe(0);
    press('keydown', 'AltLeft', true);
    press('keydown', 'KeyA', false);
    expect(held.size).toBe(0);
  });
});
