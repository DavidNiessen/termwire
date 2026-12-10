// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it, vi } from 'vitest';

vi.mock('../lsp/manager', () => ({ clientFor: () => null }));
vi.mock('../refactor/previews', () => ({ previewPlaces: () => Promise.resolve([]) }));
vi.mock('./navigate', () => ({ navigate: vi.fn() }));

const { targetOfClick } = await import('./gesture');

const none = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
const mods = (...keys: (keyof typeof none)[]) => ({
  ...none,
  ...Object.fromEntries(keys.map((k) => [k, true])),
});

describe('targetOfClick', () => {
  it('goes to the declaration with the trigger alone, as IntelliJ', () => {
    expect(targetOfClick(mods('metaKey'), 'metaKey')).toBe('declaration');
    expect(targetOfClick(mods('ctrlKey'), 'ctrlKey')).toBe('declaration');
  });

  it('goes to implementations with Alt and to the type with Shift', () => {
    expect(targetOfClick(mods('metaKey', 'altKey'), 'metaKey')).toBe('implementation');
    expect(targetOfClick(mods('ctrlKey', 'altKey'), 'ctrlKey')).toBe('implementation');
    expect(targetOfClick(mods('metaKey', 'shiftKey'), 'metaKey')).toBe('typeDeclaration');
  });

  it('does nothing without the trigger or with keys that mean something else', () => {
    expect(targetOfClick(none, 'metaKey')).toBeNull();
    // Ctrl+click is a right click on macOS, not a navigation.
    expect(targetOfClick(mods('ctrlKey'), 'metaKey')).toBeNull();
    expect(targetOfClick(mods('metaKey', 'ctrlKey'), 'metaKey')).toBeNull();
    expect(targetOfClick(mods('metaKey', 'altKey', 'shiftKey'), 'metaKey')).toBeNull();
  });

  it('uses ⌘/Ctrl as the second key when Alt navigates (⌘ adds cursors)', () => {
    expect(targetOfClick(mods('altKey'), 'altKey')).toBe('declaration');
    expect(targetOfClick(mods('altKey', 'metaKey'), 'altKey')).toBe('implementation');
    expect(targetOfClick(mods('altKey', 'shiftKey'), 'altKey')).toBe('typeDeclaration');
  });
});
