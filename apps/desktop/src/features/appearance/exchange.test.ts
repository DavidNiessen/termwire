// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { AssetRecord } from './assets';
import { BUILTIN_THEMES, defaultTheme } from './builtins';
import { readThemeFile, themeAssets, themeFile, themeFileName } from './exchange';
import type { ThemeDef } from './model';
import { EMPTY_LIBRARY } from './prefs';
import { ThemeError } from './validate';

const FONT: AssetRecord = {
  id: 'f1',
  name: 'My Font',
  kind: 'font',
  mime: 'font/woff2',
  data: 'AAAA',
};
const IMAGE: AssetRecord = {
  id: 'i1',
  name: 'Sky',
  kind: 'image',
  mime: 'image/webp',
  data: 'BBBB',
};

function custom(): ThemeDef {
  return {
    ...defaultTheme('dark'),
    id: 'mine',
    name: 'Mine',
    basedOn: 'pulse-iris',
    fonts: { ui: 'asset:f1', display: 'Archivo Variable', mono: 'JetBrains Mono' },
    background: { kind: 'image', asset: 'asset:i1', fit: 'cover', blur: 4, dim: 0.2 },
  };
}

const load = (id: string) => Promise.resolve([FONT, IMAGE].find((a) => a.id === id) ?? null);

describe('theme files', () => {
  it('embeds the fonts and images a theme uses', async () => {
    const theme = custom();
    expect(themeAssets(theme)).toEqual(['f1', 'i1']);
    const text = await themeFile(theme, load);
    const json = JSON.parse(text) as { format: string; theme: ThemeDef; assets: object };
    expect(json.format).toBe('termwire-theme');
    expect(json.theme.basedOn).toBeUndefined();
    expect(Object.keys(json.assets)).toEqual(['f1', 'i1']);
    expect(themeFileName(theme)).toBe('mine.termwire-theme.json');
  });

  it('reads a file back with new asset ids', async () => {
    const parsed = readThemeFile(await themeFile(custom(), load), EMPTY_LIBRARY);
    expect(parsed.theme.id).toBe('mine');
    expect(parsed.theme.name).toBe('Mine');
    expect(parsed.assets).toHaveLength(2);
    const [font, image] = parsed.assets;
    expect(parsed.theme.fonts.ui).toBe(`asset:${font?.id ?? ''}`);
    expect(parsed.theme.background).toMatchObject({
      kind: 'image',
      asset: `asset:${image?.id ?? ''}`,
    });
    expect(font?.id).not.toBe('f1');
  });

  it('renames a theme whose id or name is taken', async () => {
    const library = { ...EMPTY_LIBRARY, themes: [custom()] };
    const parsed = readThemeFile(await themeFile(custom(), load), library);
    expect(parsed.theme.id).not.toBe('mine');
    expect(parsed.theme.name).toBe('Mine 2');
    const builtin = BUILTIN_THEMES[0];
    if (!builtin) throw new Error('no themes');
    const again = readThemeFile(JSON.stringify(builtin), EMPTY_LIBRARY);
    expect(again.theme.id).not.toBe(builtin.id);
  });

  it('drops embedded files that are not fonts or images, and references to them', async () => {
    const text = await themeFile(custom(), load);
    const json = JSON.parse(text) as { assets: Record<string, Record<string, string>> };
    json.assets.f1 = { name: 'x', kind: 'font', mime: 'text/html', data: 'AAAA' };
    json.assets.i1 = { name: 'x', kind: 'image', mime: 'image/webp', data: '<script>' };
    const parsed = readThemeFile(JSON.stringify(json), EMPTY_LIBRARY);
    expect(parsed.assets).toHaveLength(0);
    expect(parsed.theme.fonts.ui).toBe(defaultTheme('dark').fonts.ui);
    expect(parsed.theme.background.kind).not.toBe('image');
  });

  it('refuses what is not a theme', () => {
    expect(() => readThemeFile('not json', EMPTY_LIBRARY)).toThrow(ThemeError);
    expect(() => readThemeFile('{"format":"termwire-theme","theme":{}}', EMPTY_LIBRARY)).toThrow(
      ThemeError,
    );
  });
});
