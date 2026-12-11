// SPDX-License-Identifier: GPL-3.0-or-later
/** The appearance documents: preferences and the theme library, with their validation. */
import { DEFAULT_DARK, DEFAULT_LIGHT } from './builtins';
import type { ThemeDef } from './model';
import { parseTheme } from './parse';

export type ThemeMode = 'system' | 'dark' | 'light';

/** How often animated backgrounds draw: every frame re-frosts the glass panes above them. */
export type FrameRate = 'smooth' | 'balanced' | 'saver';

export const FRAME_INTERVAL: Record<FrameRate, number> = {
  smooth: 1000 / 30,
  balanced: 1000 / 15,
  saver: 1000 / 6,
};

/**
 * The `appearance` settings document. Version 2 came with Basalt as the default theme: see
 * `cleanPrefs` for what happens to version 1's.
 */
export interface AppearancePrefs {
  version: 2;
  mode: ThemeMode;
  /** Theme used in dark mode (and in "System" mode when the system is dark). */
  themeDark: string;
  /** Theme used in light mode. */
  themeLight: string;
  /** Animated backgrounds move (they also hold still with prefers-reduced-motion). */
  animate: boolean;
  frameRate: FrameRate;
  /** Animated backgrounds hold still while the window is not focused. */
  pauseUnfocused: boolean;
  /** Unfocused panes of a split are drawn slightly dimmed. */
  dimInactivePanes: boolean;
}

/** An imported font or image, as listed in the `themes` document (its data is stored apart). */
export interface AssetMeta {
  id: string;
  name: string;
  kind: 'font' | 'image';
  mime: string;
  /** Size of the data in bytes. */
  size: number;
}

/** The `themes` settings document. */
export interface ThemeLibrary {
  themes: ThemeDef[];
  assets: AssetMeta[];
}

export const DEFAULT_PREFS: AppearancePrefs = {
  version: 2,
  mode: 'system',
  themeDark: DEFAULT_DARK,
  themeLight: DEFAULT_LIGHT,
  animate: true,
  frameRate: 'balanced',
  // An animated background that nobody looks at only costs battery and GPU time.
  pauseUnfocused: true,
  dimInactivePanes: false,
};

export const EMPTY_LIBRARY: ThemeLibrary = { themes: [], assets: [] };

const PRESETS = ['iris', 'glacier', 'ember', 'rose', 'moss', 'mono'];

/**
 * Preferences from before themes (stored by the UI store under `termwire:ui`): the app theme,
 * the colour preset, the animated background and pane dimming.
 */
export function legacyPrefs(raw: string | null): AppearancePrefs | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { state?: Record<string, unknown> };
    const s = parsed.state ?? {};
    if (!('preset' in s) && !('theme' in s) && !('animatedBackground' in s)) return null;
    // A colour preset that was chosen stays (as its Pulse theme); without one, the default.
    const preset = PRESETS.includes(s.preset as string) ? (s.preset as string) : null;
    return {
      ...DEFAULT_PREFS,
      mode: s.theme === 'dark' || s.theme === 'light' ? s.theme : 'system',
      themeDark: preset ? `pulse-${preset}` : DEFAULT_PREFS.themeDark,
      themeLight: preset ? `pulse-${preset}-light` : DEFAULT_PREFS.themeLight,
      animate: s.animatedBackground !== false,
      dimInactivePanes: s.dimInactivePanes === true,
    };
  } catch {
    return null;
  }
}

const MODES = ['system', 'dark', 'light'];
const RATES = ['smooth', 'balanced', 'saver'];

/** The default themes before version 2 of the preferences (Pulse · Iris and its light one). */
const OLD_DEFAULTS = ['pulse-iris', 'pulse-iris-light'] as const;

/**
 * Valid preferences from a stored document (bad values take the defaults). Preferences from
 * before Basalt was the default (version 1) that still name the old default themes in both
 * slots never had a theme chosen: they take the new defaults. A theme chosen in either slot
 * stays, and from version 2 on whatever is stored stays.
 */
export function cleanPrefs(v: unknown): AppearancePrefs {
  const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
  const str = (x: unknown, d: string) => (typeof x === 'string' && x.length <= 64 ? x : d);
  const bool = (x: unknown, d: boolean) => (typeof x === 'boolean' ? x : d);
  let themeDark = str(o.themeDark, DEFAULT_PREFS.themeDark);
  let themeLight = str(o.themeLight, DEFAULT_PREFS.themeLight);
  if (o.version !== 2 && themeDark === OLD_DEFAULTS[0] && themeLight === OLD_DEFAULTS[1]) {
    themeDark = DEFAULT_PREFS.themeDark;
    themeLight = DEFAULT_PREFS.themeLight;
  }
  return {
    version: 2,
    mode: MODES.includes(o.mode as string) ? (o.mode as AppearancePrefs['mode']) : 'system',
    themeDark,
    themeLight,
    animate: bool(o.animate, DEFAULT_PREFS.animate),
    frameRate: RATES.includes(o.frameRate as string)
      ? (o.frameRate as AppearancePrefs['frameRate'])
      : DEFAULT_PREFS.frameRate,
    pauseUnfocused: bool(o.pauseUnfocused, DEFAULT_PREFS.pauseUnfocused),
    dimInactivePanes: bool(o.dimInactivePanes, DEFAULT_PREFS.dimInactivePanes),
  };
}

/** A valid library from a stored document: invalid themes and listings are dropped. */
export function cleanLibrary(v: unknown): ThemeLibrary {
  const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
  const themes = (Array.isArray(o.themes) ? o.themes : []).flatMap((t) => {
    try {
      return [parseTheme(t)];
    } catch {
      return [];
    }
  });
  const assets = (Array.isArray(o.assets) ? o.assets : []).filter(
    (a): a is AssetMeta =>
      typeof a === 'object' &&
      a !== null &&
      typeof (a as AssetMeta).id === 'string' &&
      /^[a-z0-9-]{1,40}$/.test((a as AssetMeta).id) &&
      typeof (a as AssetMeta).name === 'string' &&
      ((a as AssetMeta).kind === 'font' || (a as AssetMeta).kind === 'image'),
  );
  return { themes, assets };
}
