// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { BUILTIN_THEMES, DEFAULT_DARK, DEFAULT_LIGHT, defaultTheme } from './builtins';
import {
  contrast,
  ensureContrast,
  limitLuminance,
  luminance,
  luminanceLimits,
  mix,
  parseHex,
  toHex,
} from './color';
import { textBackdrops, themeTokens } from './derive';
import { readableTexts, THEME_SCHEMA } from './model';
import { DEFAULT_PREFS, cleanLibrary, cleanPrefs, legacyPrefs } from './prefs';
import { ThemeError, normalizeTheme } from './validate';

const PALETTE = {
  background: '#000000',
  foreground: '#ffffff',
  cursor: '#ffffff',
  selection: '#333333',
  ansi: Array<string>(8).fill('#808080'),
  bright: Array<string>(8).fill('#a0a0a0'),
};
const normalize = (v: unknown) => normalizeTheme(v, defaultTheme, PALETTE);

describe('colour helpers', () => {
  it('parses and prints hex', () => {
    expect(parseHex('#abc')).toEqual({ r: 170, g: 187, b: 204, a: 1 });
    expect(toHex(parseHex('#11223380')!)).toBe('#11223380');
    expect(parseHex('red')).toBeNull();
  });
  it('mixes and measures contrast', () => {
    expect(mix('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(contrast('#ffffff', '#000000')).toBeCloseTo(21, 0);
    expect(contrast(ensureContrast('#777777', '#000000', 7), '#000000')).toBeGreaterThanOrEqual(7);
  });
  it('limits what lies behind text so it stays readable', () => {
    // Light text on a dark theme: only a ceiling, and each text colour keeps 4.5:1 at it.
    const [min, max] = luminanceLimits(['#eeeeee', '#999999', '#a594ff'], '#101014');
    expect(min).toBe(0);
    const brightest = limitLuminance('#ffffff', [min, max]);
    expect(luminance(brightest)).toBeCloseTo(max, 2);
    for (const text of ['#eeeeee', '#999999', '#a594ff']) {
      expect(contrast(text, brightest), text).toBeGreaterThanOrEqual(4.45);
    }
    // Dark text on a light theme: only a floor.
    const [lo, hi] = luminanceLimits(['#1a1a1a', '#555555'], '#fafafa');
    expect(hi).toBe(1);
    expect(contrast('#555555', limitLuminance('#000000', [lo, hi]))).toBeGreaterThanOrEqual(4.45);
    // Colours inside the limits stay as they are.
    expect(limitLuminance('#202020', [min, max])).toBe('#202020');
    // Never stricter than the theme's own background, even when its text is faint on it.
    const [, faint] = luminanceLimits(['#888888', '#777777'], '#666666');
    expect(faint).toBeGreaterThanOrEqual(luminance('#666666'));
  });
  it('keeps the hue when dimming', () => {
    const dimmed = parseHex(limitLuminance('#ff8000', [0, 0.05]))!;
    expect(dimmed.r).toBeGreaterThan(dimmed.g);
    expect(dimmed.b).toBe(0);
  });
});

describe('theme tokens', () => {
  it('reproduces the stylesheet values for the default dark theme', () => {
    const t = themeTokens(BUILTIN_THEMES.find((x) => x.id === DEFAULT_DARK)!);
    expect(t['--bg']).toBe('#0c0e12');
    expect(t['--accent']).toBe('#a594ff');
    expect(t['--accent-text']).toBe('#b3a5ff');
    expect(t['--text-muted']).toBe('#acb1b9');
    expect(t['--glow-1']).toBe('42 47 58');
    expect(t['--glow-2']).toBe('27 30 37');
    expect(t['--sidebar']).toBe('#15171c');
    expect(t['--surface-1']).toBe('#15171c');
    expect(t['--surface-2']).toBe('rgb(255 255 255 / 0.045)');
    expect(t['--glass-pop']).toBe('color-mix(in oklab, #15171c 93%, #ffffff)');
    expect(t['--glass-blur']).toBe('0px');
    expect(t['--danger']).toBe('#f59698');
    expect(t['--display-weight']).toBe('640');
    expect(t['--ui-weight']).toBe('450');
  });
  it('reproduces the stylesheet values for the default light theme', () => {
    const t = themeTokens(BUILTIN_THEMES.find((x) => x.id === DEFAULT_LIGHT)!);
    expect(t['--bg']).toBe('#e6e7eb');
    expect(t['--accent']).toBe('#5b47e0');
    expect(t['--sidebar']).toBe('#fbfbfc');
    expect(t['--surface-1']).toBe('#fbfbfc');
    expect(t['--text-subtle']).toBe('#545862');
    expect(t['--success']).toBe('#116631');
    expect(t['--glow-strength']).toBe('0.3');
  });
  it('keeps Pulse glass over the glow, in its own wide titles', () => {
    const t = themeTokens(BUILTIN_THEMES.find((x) => x.id === 'pulse-iris')!);
    expect(t['--bg']).toBe('#0d0c12');
    expect(t['--sidebar']).toBe('color-mix(in oklab, #0d0c12 45%, transparent)');
    expect(t['--surface-1']).toBe('color-mix(in oklab, #0d0c12 72%, transparent)');
    expect(t['--glass-blur']).toBe('22px');
    expect(t['--glow-1']).toBe('130 110 255');
    expect(t['--display-stretch']).toBe('125%');
    expect(t['--display-weight']).toBe('800');
    expect(t['--ui-weight']).toBe('500');
    const light = themeTokens(BUILTIN_THEMES.find((x) => x.id === 'pulse-iris-light')!);
    expect(light['--sidebar']).toBe('color-mix(in oklab, #ffffff 42%, transparent)');
  });
  it('makes solid surfaces opaque and unblurred', () => {
    const t = themeTokens(BUILTIN_THEMES.find((x) => x.id === 'graphite')!);
    expect(t['--surface-1']).toBe('#181818');
    expect(t['--sidebar']).toBe('#181818');
    expect(t['--glass-blur']).toBe('0px');
  });
});

describe('built-in themes', () => {
  const ids = BUILTIN_THEMES.map((t) => t.id);
  it('have unique ids and valid pairs', () => {
    expect(new Set(ids).size).toBe(ids.length);
    for (const t of BUILTIN_THEMES) {
      if (!t.pair) continue;
      const pair = BUILTIN_THEMES.find((x) => x.id === t.pair);
      expect(pair, t.id).toBeDefined();
      expect(pair?.scheme, t.id).not.toBe(t.scheme);
    }
  });
  it('survive validation unchanged', () => {
    for (const t of BUILTIN_THEMES) {
      expect(normalize(JSON.parse(JSON.stringify(t)))).toEqual(JSON.parse(JSON.stringify(t)));
    }
  });
  it.each(BUILTIN_THEMES.map((t) => [t.id, t] as const))('%s is readable', (_, t) => {
    const c = t.colors;
    for (const bg of [c.bg, c.panel]) {
      expect(contrast(c.text, bg), 'text').toBeGreaterThanOrEqual(7);
      expect(contrast(c.textMuted, bg), 'muted').toBeGreaterThanOrEqual(4.5);
      expect(contrast(c.textSubtle, bg), 'subtle').toBeGreaterThanOrEqual(3.5);
      expect(contrast(c.accentText, bg), 'accent text').toBeGreaterThanOrEqual(3);
    }
    expect(contrast(c.accentFg, c.accent), 'on accent').toBeGreaterThanOrEqual(4.5);
    expect(contrast(c.primaryFg, c.primary), 'on primary').toBeGreaterThanOrEqual(4.5);
  });

  it.each(BUILTIN_THEMES.map((t) => [t.id, t] as const))(
    '%s keeps its text readable on raised surfaces and fills',
    (_, t) => {
      const c = t.colors;
      const tokens = themeTokens(t);
      const token = (name: `--${string}`) => {
        const value = tokens[name];
        expect(value, name).toBeDefined();
        return value ?? '';
      };
      // The page, panels and popovers, and on each a hovered row, a chip, a selected row.
      const on = textBackdrops(t);
      expect(on).toEqual(expect.arrayContaining([c.bg, c.panel]));
      for (const name of [
        '--text-muted',
        '--text-subtle',
        '--accent-text',
        '--success',
        '--warning',
        '--danger',
        '--info',
      ] as const) {
        for (const bg of on) {
          expect(contrast(token(name), bg), `${name} on ${bg}`).toBeGreaterThanOrEqual(4.5);
        }
      }
      for (const fill of ['success', 'warning', 'danger', 'info'] as const) {
        expect(
          contrast(token(`--${fill}-fg`), token(`--${fill}`)),
          `on ${fill}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    },
  );
  it.each(
    BUILTIN_THEMES.filter((t) => t.surfaces.style === 'solid').map((t) => [t.id, t] as const),
  )('%s sets its panes apart from the window frame', (_, t) => {
    // Panes have no border of their own: a flat theme's panel colour must differ from its
    // frame (`bg`) for the gaps between the panes to show.
    expect(contrast(t.colors.panel, t.colors.bg)).toBeGreaterThanOrEqual(1.04);
  });
  it.each(
    BUILTIN_THEMES.filter((t) => t.background.kind !== 'solid').map((t) => [t.id, t] as const),
  )('%s keeps its text readable straight on its picture', (_, t) => {
    // The lock screen and the window's frame set body, secondary and accent text right on
    // the background picture: at its brightest (darkest on light themes) they keep 4.5:1.
    expect(t.overlay.readable).toBe(true);
    const limits = luminanceLimits(readableTexts(t), t.colors.bg);
    const extremes = [limitLuminance('#ffffff', limits), limitLuminance('#000000', limits)];
    for (const text of readableTexts(t)) {
      for (const under of extremes) {
        expect(contrast(text, under), `${text} on ${under}`).toBeGreaterThanOrEqual(4.45);
      }
    }
  });
});

describe('normalizeTheme', () => {
  it('fills a minimal theme from the defaults', () => {
    const t = normalize({ name: 'Mine', scheme: 'light', colors: { accent: '#ff0000' } });
    expect(t.id).toBe('mine');
    expect(t.schema).toBe(THEME_SCHEMA);
    expect(t.colors.accent).toBe('#ff0000');
    expect(t.colors.bg).toBe(defaultTheme('light').colors.bg);
  });
  it('drops hostile and invalid values', () => {
    const t = normalize({
      name: 'X\u0000<script>',
      id: '../../etc',
      colors: { bg: 'url(javascript:alert(1))', text: '#fff' },
      fonts: { ui: 'Evil"; } body { display:none', mono: 'asset:../x' },
      surfaces: { blur: 9999, translucency: -3 },
      background: { kind: 'animated', effect: 'nope', colors: ['red'], speed: 100 },
      extra: 'ignored',
    });
    expect(t.id).toBe('x-script');
    expect(t.colors.bg).toBe(defaultTheme('dark').colors.bg);
    expect(t.colors.text).toBe('#fff');
    expect(t.fonts.ui).toBe(defaultTheme('dark').fonts.ui);
    expect(t.fonts.mono).toBe(defaultTheme('dark').fonts.mono);
    expect(t.surfaces.blur).toBe(60);
    expect(t.surfaces.translucency).toBe(0);
    expect(t.background).toMatchObject({ kind: 'animated', effect: 'glow', speed: 3 });
    expect('extra' in t).toBe(false);
  });
  it('keeps an image background whose image is not chosen yet', () => {
    const image = { kind: 'image', fit: 'cover', blur: 0, dim: 0.3 };
    expect(normalize({ name: 'I', background: { ...image, asset: '' } }).background).toEqual({
      ...image,
      asset: '',
    });
    expect(
      normalize({ name: 'I', background: { ...image, asset: 'asset:abc-1' } }).background,
    ).toMatchObject({ kind: 'image', asset: 'asset:abc-1' });
    // Anything else is not an image of the vault: the default background instead.
    for (const asset of ['https://example.com/x.png', 'asset:../x', 'abc']) {
      expect(normalize({ name: 'I', background: { ...image, asset } }).background).toEqual(
        defaultTheme('dark').background,
      );
    }
  });
  it('keeps the editor colours and drops invalid ones', () => {
    const t = normalize({
      name: 'E',
      editor: {
        syntax: 'app',
        tokens: { keyword: { color: '#FF0000', bold: true }, string: { color: 'red' } },
        backdrop: 'solid',
        opacity: 9,
        colors: { cursor: '#00ff00', selection: 'url(x)', background: null },
        brackets: ['#111111', '#222222'],
      },
    });
    expect(t.editor.syntax).toBe('app');
    expect(t.editor.tokens.keyword).toEqual({ color: '#ff0000', bold: true, italic: false });
    expect(t.editor.tokens.string.color).toBeNull();
    expect(t.editor.tokens.comment.italic).toBe(true);
    expect(t.editor.backdrop).toBe('solid');
    expect(t.editor.opacity).toBe(1);
    expect(t.editor.colors.cursor).toBe('#00ff00');
    expect(t.editor.colors.selection).toBeNull();
    // Bracket colours come as a set of six or not at all.
    expect(t.editor.brackets).toBeNull();
    expect(normalize({ name: 'E' }).editor).toEqual(defaultTheme('dark').editor);
  });
  it('refuses what it cannot use', () => {
    expect(() => normalize(null)).toThrow(ThemeError);
    expect(() => normalize({ colors: {} })).toThrow(ThemeError);
    expect(() => normalize({ name: 'Future', schema: THEME_SCHEMA + 1 })).toThrow(ThemeError);
  });
  it('keeps a custom terminal palette', () => {
    const t = normalize({
      name: 'P',
      terminal: { palette: { background: '#101010', ansi: ['#ff0000'] }, backdrop: 'solid' },
    });
    expect(t.terminal.palette).toMatchObject({ background: '#101010', foreground: '#ffffff' });
    expect(typeof t.terminal.palette === 'object' && t.terminal.palette.ansi[0]).toBe('#ff0000');
  });
});

describe('appearance preferences', () => {
  it('carry over the settings from before themes', () => {
    const raw = JSON.stringify({
      state: { theme: 'light', preset: 'ember', animatedBackground: false, dimInactivePanes: true },
      version: 2,
    });
    expect(legacyPrefs(raw)).toEqual({
      ...DEFAULT_PREFS,
      mode: 'light',
      themeDark: 'pulse-ember',
      themeLight: 'pulse-ember-light',
      animate: false,
      dimInactivePanes: true,
    });
    // A theme mode without a chosen preset: the default themes.
    expect(legacyPrefs(JSON.stringify({ state: { theme: 'dark' } }))).toEqual({
      ...DEFAULT_PREFS,
      mode: 'dark',
    });
    expect(legacyPrefs(JSON.stringify({ state: { hostView: 'grid' } }))).toBeNull();
    expect(legacyPrefs('not json')).toBeNull();
  });
  it('move untouched old defaults to Basalt and keep chosen themes', () => {
    const old = {
      version: 1,
      mode: 'dark',
      themeDark: 'pulse-iris',
      themeLight: 'pulse-iris-light',
    };
    expect(cleanPrefs(old)).toEqual({ ...DEFAULT_PREFS, mode: 'dark' });
    expect(cleanPrefs({ ...old, version: undefined })).toMatchObject({ themeDark: 'basalt' });
    // A theme chosen in either slot keeps both.
    expect(cleanPrefs({ ...old, themeLight: 'paper' })).toMatchObject({
      themeDark: 'pulse-iris',
      themeLight: 'paper',
    });
    expect(cleanPrefs({ ...old, themeDark: 'pulse-ember' })).toMatchObject({
      themeDark: 'pulse-ember',
      themeLight: 'pulse-iris-light',
    });
    // From version 2 on, Pulse · Iris is a choice like any other.
    expect(cleanPrefs({ ...old, version: 2 })).toMatchObject({
      version: 2,
      themeDark: 'pulse-iris',
      themeLight: 'pulse-iris-light',
    });
  });
  it('are cleaned when read', () => {
    expect(cleanPrefs({ mode: 'neon', frameRate: 'fast', animate: 'yes' })).toEqual(DEFAULT_PREFS);
    const lib = cleanLibrary({
      themes: [{ name: 'Ok' }, { nope: true }, 'x'],
      assets: [
        { id: '../x', name: 'a', kind: 'font' },
        { id: 'abc', name: 'b', kind: 'image' },
      ],
    });
    expect(lib.themes.map((t) => t.id)).toEqual(['ok']);
    expect(lib.assets.map((a) => a.id)).toEqual(['abc']);
  });
});
