// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Changing themes. Built-in themes stay as they are: the first change to one saves a copy
 * ("<name> (custom)") that takes its place, and changes go to that copy. Custom themes can be
 * reset to the theme they were made from.
 */
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { defaultTheme, isBuiltin } from './builtins';
import { contrast, ensureContrast, hsl, hslHex, isLight, mix, rotateHue } from './color';
import type { AnimatedBackground, Scheme, ThemeColors, ThemeDef } from './model';
import { allThemes, themeById, useActiveTheme } from './resolve';
import { useAppearance, type ThemeLibrary } from './store';
import { slug } from './validate';

/** `base`, or `base-2`, `base-3`… whichever no theme has. */
export function uniqueId(base: string, library: ThemeLibrary): string {
  const taken = new Set(allThemes(library).map((t) => t.id));
  const root = slug(base);
  if (!taken.has(root)) return root;
  for (let n = 2; ; n++) if (!taken.has(`${root}-${String(n)}`)) return `${root}-${String(n)}`;
}

/** `name`, or `name 2`, `name 3`… whichever no theme has. */
export function uniqueName(name: string, library: ThemeLibrary): string {
  const taken = new Set(allThemes(library).map((t) => t.name.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  for (let n = 2; ; n++)
    if (!taken.has(`${name} ${String(n)}`.toLowerCase())) return `${name} ${String(n)}`;
}

/** A copy of `theme` under a new id and name, remembering where it came from. */
export function copyTheme(theme: ThemeDef, name: string, library: ThemeLibrary): ThemeDef {
  const unique = uniqueName(name, library);
  const { pair: _pair, ...rest } = theme;
  return {
    ...structuredClone(rest),
    id: uniqueId(unique, library),
    name: unique,
    basedOn: isBuiltin(theme.id) ? theme.id : (theme.basedOn ?? theme.id),
  };
}

/** A new, plain theme of `scheme` to start from. */
export function blankTheme(scheme: Scheme, library: ThemeLibrary): ThemeDef {
  return copyTheme(
    defaultTheme(scheme),
    scheme === 'dark' ? 'My theme' : 'My light theme',
    library,
  );
}

/** The theme a custom theme was made from, if it still exists. */
export function originalOf(theme: ThemeDef, library: ThemeLibrary): ThemeDef | undefined {
  return theme.basedOn ? themeById(theme.basedOn, library) : undefined;
}

/** `theme` with everything but its identity taken from `original`. */
export function resetTo(theme: ThemeDef, original: ThemeDef): ThemeDef {
  const { pair: _pair, ...rest } = structuredClone(original);
  return { ...rest, id: theme.id, name: theme.name, basedOn: original.id };
}

/**
 * Colours for a whole theme from one: the accent and glow in it, backgrounds and text tinted
 * with its hue, every text colour readable on the background.
 */
export function colorsFrom(seed: string, scheme: Scheme, base: ThemeColors): ThemeColors {
  const [h, s] = hsl(seed);
  const tint = Math.min(s, 0.5);
  const dark = scheme === 'dark';
  const bg = dark ? hslHex(h, tint * 0.45, 0.06) : hslHex(h, tint * 0.5, 0.95);
  const panel = dark ? hslHex(h, tint * 0.4, 0.085) : hslHex(h, tint * 0.3, 0.995);
  const text = dark ? hslHex(h, tint * 0.25, 0.96) : hslHex(h, tint * 0.4, 0.1);
  const accent = dark ? ensureContrast(seed, bg, 4.5) : ensureContrast(seed, bg, 3);
  const onAccent = (c: string) => {
    const light = hslHex(h, tint * 0.2, 0.98);
    const darkFg = hslHex(h, tint * 0.6, 0.08);
    return contrast(darkFg, c) >= contrast(light, c) ? darkFg : light;
  };
  return {
    ...base,
    bg,
    panel,
    text: ensureContrast(text, bg, 7),
    textMuted: ensureContrast(mix(text, bg, 0.3), bg, 4.5),
    textSubtle: ensureContrast(mix(text, bg, 0.45), bg, 3.5),
    primary: dark ? hslHex(h, tint * 0.2, 0.98) : hslHex(h, tint * 0.5, 0.1),
    primaryHover: dark ? hslHex(h, tint * 0.25, 0.9) : hslHex(h, tint * 0.45, 0.2),
    primaryFg: dark ? hslHex(h, tint * 0.6, 0.07) : hslHex(h, tint * 0.2, 0.98),
    accent,
    accentHover: dark ? mix(accent, '#ffffff', 0.15) : mix(accent, '#000000', 0.12),
    accentFg: onAccent(accent),
    accentText: ensureContrast(accent, bg, 4.5),
    success: ensureContrast(base.success, bg, 3),
    warning: ensureContrast(base.warning, bg, 3),
    danger: ensureContrast(base.danger, bg, 3),
    info: ensureContrast(base.info, bg, 3),
    glow: [seed, rotateHue(seed, 35)],
  };
}

/** `theme` recoloured from one colour (also its background's colours). */
export function themeFrom(seed: string, theme: ThemeDef): ThemeDef {
  const colors = colorsFrom(seed, theme.scheme, theme.colors);
  const b = theme.background;
  let background = b;
  if (b.kind === 'animated') {
    const ramp: AnimatedBackground['colors'] =
      b.effect === 'glow'
        ? [...colors.glow]
        : [
            mix(colors.bg, seed, isLight(colors.bg) ? 0.35 : 0.3),
            seed,
            rotateHue(seed, 30),
            rotateHue(seed, -30),
          ].slice(0, Math.max(2, b.colors.length));
    background = { ...b, colors: ramp };
  } else if (b.kind === 'gradient') {
    const [h0] = hsl(b.stops[0]?.color ?? seed);
    const [h1] = hsl(seed);
    background = {
      ...b,
      stops: b.stops.map((st) => ({ ...st, color: rotateHue(st.color, h1 - h0) })),
    };
  }
  return { ...theme, colors, background };
}

/**
 * The theme being edited (the active one) and a way to change it. Changing a built-in theme
 * saves a copy that becomes the active theme of its scheme.
 */
export function useThemeEditor() {
  const { t } = useTranslation();
  const theme = useActiveTheme();
  const library = useAppearance((s) => s.library);
  const builtin = isBuiltin(theme.id);
  const change = (fn: (theme: ThemeDef) => ThemeDef) => {
    const state = useAppearance.getState();
    let next = fn(theme);
    if (builtin) {
      next = copyTheme(next, `${theme.name} (custom)`, state.library);
      toast(t('appearance.forked', { name: next.name }));
    }
    state.saveTheme(next);
    if (builtin) {
      state.setPrefs(theme.scheme === 'dark' ? { themeDark: next.id } : { themeLight: next.id });
    }
  };
  return { theme, builtin, original: originalOf(theme, library), change };
}
