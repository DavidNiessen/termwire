// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Theme files (`<name>.termwire-theme.json`): a theme and the fonts and images it uses, so a
 * theme opens the same on another computer. Imports are checked like anything from outside:
 * the theme by the validator, embedded files by type and size. A theme whose id or name is
 * taken comes in under a new one.
 */
import { MAX_FONT_BYTES, MAX_IMAGE_BYTES, newAssetId, type AssetRecord } from './assets';
import { defaultTheme, isBuiltin } from './builtins';
import { uniqueId, uniqueName } from './edit';
import { ASSET_PREFIX, THEME_SCHEMA, assetId, type ThemeDef } from './model';
import { parseTheme } from './parse';
import type { ThemeLibrary } from './prefs';
import { ThemeError, slug } from './validate';

export const THEME_FILE_FORMAT = 'termwire-theme';
export const THEME_FILE_EXTENSION = '.termwire-theme.json';

export interface ThemeFile {
  format: typeof THEME_FILE_FORMAT;
  schema: number;
  theme: ThemeDef;
  /** Embedded fonts and images, by the asset id the theme names. */
  assets: Record<string, Omit<AssetRecord, 'id'>>;
}

const MIMES: Record<AssetRecord['kind'], RegExp> = {
  font: /^font\/(ttf|otf|woff2?)$/,
  image: /^image\/(webp|jpeg|png|gif|avif)$/,
};

/** The asset ids `theme` uses (its imported fonts and background image). */
export function themeAssets(theme: ThemeDef): string[] {
  const refs = [theme.fonts.ui, theme.fonts.display, theme.fonts.mono];
  if (theme.background.kind === 'image') refs.push(theme.background.asset);
  return [...new Set(refs.map(assetId).filter((id): id is string => id !== null))];
}

/** A theme file of `theme` with the assets `load` finds. */
export async function themeFile(
  theme: ThemeDef,
  load: (id: string) => Promise<AssetRecord | null>,
): Promise<string> {
  const assets: ThemeFile['assets'] = {};
  for (const id of themeAssets(theme)) {
    const record = await load(id);
    if (record)
      assets[id] = { name: record.name, kind: record.kind, mime: record.mime, data: record.data };
  }
  const { basedOn: _basedOn, ...rest } = theme;
  const file: ThemeFile = { format: THEME_FILE_FORMAT, schema: THEME_SCHEMA, theme: rest, assets };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** The file name a theme is exported under. */
export function themeFileName(theme: ThemeDef): string {
  return `${slug(theme.name)}${THEME_FILE_EXTENSION}`;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** An embedded asset, if it is one Termwire accepts. */
function asset(v: unknown): Omit<AssetRecord, 'id'> | null {
  if (!isObj(v)) return null;
  const { name, kind, mime, data } = v;
  if (kind !== 'font' && kind !== 'image') return null;
  if (typeof mime !== 'string' || !MIMES[kind].test(mime)) return null;
  if (typeof data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return null;
  if ((data.length * 3) / 4 > (kind === 'font' ? MAX_FONT_BYTES : MAX_IMAGE_BYTES)) return null;
  const label =
    // eslint-disable-next-line no-control-regex
    typeof name === 'string' ? name.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 60) : '';
  return { name: label || kind, kind, mime, data };
}

export interface ParsedThemeFile {
  theme: ThemeDef;
  /** The assets to store, under new ids the theme now names. */
  assets: AssetRecord[];
}

/**
 * Reads a theme file (or a bare theme as JSON) for `library`: the theme gets an id and name
 * no theme has, and its embedded assets new ids. Throws a ThemeError if it can't be used.
 */
export function readThemeFile(text: string, library: ThemeLibrary): ParsedThemeFile {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ThemeError('This is not a theme file (it is not valid JSON).');
  }
  const file = isObj(json) && json.format === THEME_FILE_FORMAT ? json : null;
  const raw = file ? file.theme : json;
  let theme = parseTheme(raw);
  // New ids for the embedded assets (an asset with the same id here may be another file).
  const ids = new Map<string, string>();
  const assets: AssetRecord[] = [];
  const embedded = file && isObj(file.assets) ? file.assets : {};
  for (const [id, value] of Object.entries(embedded)) {
    const a = asset(value);
    if (!a) continue;
    const fresh = newAssetId();
    ids.set(id, fresh);
    assets.push({ ...a, id: fresh });
  }
  const remap = (ref: string, fallback: string) => {
    const id = assetId(ref);
    if (!id) return ref;
    const fresh = ids.get(id);
    return fresh ? `${ASSET_PREFIX}${fresh}` : fallback;
  };
  const defaults = defaultTheme(theme.scheme);
  theme = {
    ...theme,
    fonts: {
      ui: remap(theme.fonts.ui, defaults.fonts.ui),
      display: remap(theme.fonts.display, defaults.fonts.display),
      mono: remap(theme.fonts.mono, defaults.fonts.mono),
    },
  };
  if (theme.background.kind === 'image') {
    const ref = remap(theme.background.asset, '');
    theme = {
      ...theme,
      background: ref ? { ...theme.background, asset: ref } : defaults.background,
    };
  }
  const { pair: _pair, basedOn: _basedOn, ...rest } = theme;
  const taken = isBuiltin(rest.id) || library.themes.some((t) => t.id === rest.id);
  const name = uniqueName(rest.name, library);
  return {
    theme: { ...rest, name, id: taken ? uniqueId(name, library) : rest.id },
    assets,
  };
}
