// SPDX-License-Identifier: GPL-3.0-or-later
/** Which theme is active: from the mode, the system's colour scheme and the two theme slots. */
import { useColorScheme } from '@/lib/platform';

import { BUILTIN_THEMES, defaultTheme } from './builtins';
import type { Scheme, ThemeDef } from './model';
import type { ThemeLibrary, ThemeMode } from './prefs';
import { useAppearance } from './store';

/** Built-in themes, then the user's own. */
export function allThemes(library: ThemeLibrary): ThemeDef[] {
  return [...BUILTIN_THEMES, ...library.themes];
}

export function themeById(id: string, library: ThemeLibrary): ThemeDef | undefined {
  return BUILTIN_THEMES.find((t) => t.id === id) ?? library.themes.find((t) => t.id === id);
}

/** Theme `id` if it exists and is of `scheme`, otherwise that scheme's default. */
export function resolveTheme(id: string, scheme: Scheme, library: ThemeLibrary): ThemeDef {
  const t = themeById(id, library);
  return t?.scheme === scheme ? t : defaultTheme(scheme);
}

/** The theme for a colour scheme with the current preferences. */
export function themeForScheme(scheme: Scheme): ThemeDef {
  const { prefs, library } = useAppearance.getState();
  return resolveTheme(scheme === 'dark' ? prefs.themeDark : prefs.themeLight, scheme, library);
}

/** The colour scheme `mode` stands for right now (outside React). */
export function schemeOf(mode: ThemeMode): Scheme {
  if (mode !== 'system') return mode;
  return typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: light)').matches
    ? 'light'
    : 'dark';
}

/** The active theme (outside React). */
export function activeTheme(): ThemeDef {
  return themeForScheme(schemeOf(useAppearance.getState().prefs.mode));
}

/** The active colour scheme, following the system in "System" mode. */
export function useScheme(): Scheme {
  return useColorScheme(useAppearance((s) => s.prefs.mode));
}

/** The active theme. */
export function useActiveTheme(): ThemeDef {
  const scheme = useScheme();
  const id = useAppearance((s) => (scheme === 'dark' ? s.prefs.themeDark : s.prefs.themeLight));
  const library = useAppearance((s) => s.library);
  return resolveTheme(id, scheme, library);
}

export { parseTheme } from './parse';
