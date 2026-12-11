// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Fonts: the ones bundled with the app, the ones installed on this computer (listed by the
 * Rust core) and font files imported into the vault (`asset:<id>`, synced and embedded in
 * exported themes). Also the fonts the terminal and editor are drawn in: their own setting,
 * else the theme's.
 */
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';

import { commands } from '@/lib/ipc';
import { useSettings } from '@/lib/queries';

import { DEFAULT_TERMINAL_SETTINGS, type TerminalSettings } from '../terminal/settings';
import { fontFromFile, registerFont, removeAsset, storeAsset } from './assets';
import { fontFamily } from './derive';
import { ASSET_PREFIX, assetId, BUNDLED_FONTS, type FontRef, type ThemeDef } from './model';
import { useActiveTheme } from './resolve';
import { useAppearance, type AssetMeta } from './store';

export type FontSource = 'bundled' | 'system' | 'imported';

export interface FontOption {
  /** What a theme stores: a family name, or `asset:<id>` for an imported font. */
  ref: FontRef;
  label: string;
  source: FontSource;
  monospace: boolean;
}

const BUNDLED: FontOption[] = [
  { ref: BUNDLED_FONTS.ui, label: 'Inter', source: 'bundled', monospace: false },
  { ref: BUNDLED_FONTS.manrope, label: 'Manrope', source: 'bundled', monospace: false },
  { ref: BUNDLED_FONTS.archivo, label: 'Archivo', source: 'bundled', monospace: false },
  { ref: BUNDLED_FONTS.mono, label: 'JetBrains Mono', source: 'bundled', monospace: true },
];

/** Families a name could be confused with: the bundled ones under their short names. */
const BUNDLED_NAMES = new Set(BUNDLED.flatMap((f) => [f.ref, f.label].map((n) => n.toLowerCase())));

/** The font families installed on this computer (none where they can't be listed). */
export function useSystemFonts() {
  return useQuery({
    queryKey: ['system-fonts'],
    queryFn: () => commands.systemFonts().catch(() => []),
    staleTime: Infinity,
  });
}

/** Every font a theme can name: bundled first, then imported, then installed. */
export function useFontOptions(): FontOption[] {
  const { data: system = [] } = useSystemFonts();
  const assets = useAppearance((s) => s.library.assets);
  return useMemo(() => {
    const imported = assets
      .filter((a) => a.kind === 'font')
      .map<FontOption>((a) => ({
        ref: `${ASSET_PREFIX}${a.id}`,
        label: a.name,
        source: 'imported',
        monospace: false,
      }));
    const installed = system
      .filter((f) => !BUNDLED_NAMES.has(f.family.toLowerCase()))
      .map<FontOption>((f) => ({
        ref: f.family,
        label: f.family,
        source: 'system',
        monospace: f.monospace,
      }));
    return [...BUNDLED, ...imported, ...installed];
  }, [system, assets]);
}

/** The label of a font a theme names (also one that isn't installed here). */
export function fontLabel(ref: FontRef, options: FontOption[]): string {
  return options.find((o) => o.ref === ref)?.label ?? ref;
}

let probe: CanvasRenderingContext2D | null | undefined;

/**
 * Whether the webview can draw a font family named by hand (where installed fonts can't be
 * listed): text in it measures differently from the generic fallbacks. Imported and bundled
 * fonts always can.
 */
export function fontAvailable(ref: FontRef): boolean {
  if (assetId(ref) || BUNDLED_NAMES.has(ref.toLowerCase())) return true;
  probe ??=
    typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  if (!probe) return true;
  const ctx = probe;
  const name = ref.replace(/["\\]/g, '');
  const text = 'mmmmmmmmmmlli1WQ@#';
  return ['monospace', 'serif', 'sans-serif'].some((generic) => {
    ctx.font = `32px ${generic}`;
    const fallback = ctx.measureText(text).width;
    ctx.font = `32px "${name}", ${generic}`;
    return ctx.measureText(text).width !== fallback;
  });
}

/** Imports a font file into the vault and loads it. */
export async function importFont(file: File): Promise<AssetMeta> {
  const meta = await storeAsset(await fontFromFile(file));
  useAppearance.getState().addAsset(meta);
  await registerFont(meta.id).catch(() => undefined);
  return meta;
}

/** Removes an imported font (themes naming it fall back to their next font). */
export async function deleteFont(id: string): Promise<void> {
  useAppearance.getState().removeAsset(id);
  await removeAsset(id);
}

/** The CSS font stack of a monospace font setting (`null`: the theme's monospace font). */
export function monoStack(family: FontRef | null | undefined, theme: ThemeDef): string {
  return fontFamily(family ?? theme.fonts.mono, 'mono');
}

/** Loads an imported font if `ref` is one. */
export function useFontRef(ref: FontRef | null | undefined): void {
  useEffect(() => {
    const id = ref ? assetId(ref) : null;
    if (id) void registerFont(id).catch(() => undefined);
  }, [ref]);
}

/** The terminal's font stack (CSS), with imported fonts loaded. */
export function useTerminalFont(): string {
  const theme = useActiveTheme();
  const { settings } = useSettings<TerminalSettings>('terminal', DEFAULT_TERMINAL_SETTINGS);
  useFontRef(settings.fontFamily ?? theme.fonts.mono);
  return monoStack(settings.fontFamily, theme);
}

/** Counts up whenever the document finishes loading fonts (to measure text again). */
export function useFontsLoaded(): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (typeof document === 'undefined' || !('fonts' in document)) return;
    const bump = () => setN((x) => x + 1);
    document.fonts.addEventListener('loadingdone', bump);
    return () => document.fonts.removeEventListener('loadingdone', bump);
  }, []);
  return n;
}
