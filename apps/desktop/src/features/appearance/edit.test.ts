// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { BUILTIN_THEMES, DEFAULT_DARK, defaultTheme } from './builtins';
import { contrast } from './color';
import { colorsFrom, copyTheme, resetTo, themeFrom, uniqueId, uniqueName } from './edit';
import { EMPTY_LIBRARY } from './prefs';

describe('editing themes', () => {
  it('copies a theme under a new id and name, remembering the original', () => {
    const base = defaultTheme('dark');
    const copy = copyTheme(base, `${base.name} (custom)`, EMPTY_LIBRARY);
    expect(copy.id).not.toBe(base.id);
    expect(copy.name).toBe('Basalt (custom)');
    expect(copy.basedOn).toBe(DEFAULT_DARK);
    expect(copy.pair).toBeUndefined();
    const again = copyTheme(base, copy.name, { ...EMPTY_LIBRARY, themes: [copy] });
    expect(again.id).not.toBe(copy.id);
    expect(again.name).toBe('Basalt (custom) 2');
  });

  it('finds free ids and names', () => {
    expect(uniqueId('Basalt', EMPTY_LIBRARY)).toBe(DEFAULT_DARK + '-2');
    expect(uniqueId('Pulse Iris', EMPTY_LIBRARY)).toBe('pulse-iris-2');
    expect(uniqueName('Graphite', EMPTY_LIBRARY)).toBe('Graphite 2');
    expect(uniqueName('Brand new', EMPTY_LIBRARY)).toBe('Brand new');
  });

  it('resets a copy to its original but keeps its identity', () => {
    const base = defaultTheme('dark');
    const copy = {
      ...copyTheme(base, 'Mine', EMPTY_LIBRARY),
      colors: { ...base.colors, accent: '#ff0000' },
    };
    const reset = resetTo(copy, base);
    expect(reset.id).toBe(copy.id);
    expect(reset.name).toBe('Mine');
    expect(reset.colors.accent).toBe(base.colors.accent);
  });

  it.each(['#ff3b30', '#34c759', '#0a84ff', '#ffd60a', '#8e8e93', '#5e5ce6'])(
    'makes readable colours from %s',
    (seed) => {
      for (const scheme of ['dark', 'light'] as const) {
        const c = colorsFrom(seed, scheme, defaultTheme(scheme).colors);
        expect(contrast(c.text, c.bg)).toBeGreaterThanOrEqual(7);
        expect(contrast(c.textMuted, c.bg)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(c.accentText, c.bg)).toBeGreaterThanOrEqual(4.4);
        expect(contrast(c.accentFg, c.accent)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(c.primaryFg, c.primary)).toBeGreaterThanOrEqual(4.5);
      }
    },
  );

  it('recolours animated backgrounds too', () => {
    const pixel = BUILTIN_THEMES.find((t) => t.id === 'crimson-pixel');
    if (!pixel) throw new Error('missing theme');
    const next = themeFrom('#22aa66', pixel);
    expect(next.background.kind).toBe('animated');
    if (next.background.kind === 'animated') expect(next.background.colors).toContain('#22aa66');
  });
});
