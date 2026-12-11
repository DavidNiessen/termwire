// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * From a theme to the design tokens the interface is styled with: the CSS custom properties
 * of styles/index.css (`--bg`, `--surface-1`, `--accent`…). Components only ever use those
 * names, so a theme restyles everything by setting them on <html> (appearance/apply.ts).
 *
 * The recipes are those of the "Pulse" design: with the default theme (Pulse · Iris) every
 * token comes out as the stylesheet's own values.
 */
import { contrast, ensureContrast, mix, rgbTriplet, withAlpha } from './color';
import {
  assetId,
  BUNDLED_FONTS,
  isBusy,
  WIDE_DISPLAY_FONTS,
  type FontRef,
  type ThemeDef,
} from './model';

export type Tokens = Record<`--${string}`, string>;

const pct = (n: number) => `${String(Math.round(n * 10) / 10)}%`;
const alpha = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000;

/** `color-mix` of `color` at `amount` (0–100) with transparency. */
function seeThrough(color: string, amount: number): string {
  return amount >= 100
    ? color
    : `color-mix(in oklab, ${color} ${pct(Math.max(0, amount))}, transparent)`;
}

/** Glass of strength `base` (the Pulse value, 0–100 opaque) at translucency `t` (0–1). */
function glass(base: number, t: number): number {
  return 100 - (100 - base) * Math.min(1, Math.max(0, t));
}

/** The CSS font-family of a font reference, with fallbacks. */
export function fontFamily(ref: FontRef, kind: 'ui' | 'display' | 'mono'): string {
  const id = assetId(ref);
  const name = id ? assetFontFamily(id) : ref.replace(/["\\]/g, '');
  const fallback =
    kind === 'mono'
      ? "'JetBrains Mono', ui-monospace, 'SF Mono', 'Cascadia Code', Menlo, Consolas, monospace"
      : "'Inter Variable', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
  return `"${name}", ${fallback}`;
}

/** The family name an imported font file is registered under. */
export function assetFontFamily(id: string): string {
  return `termwire-font-${id}`;
}

/**
 * What text is drawn on, as solid colours: the page and panels, floating layers (menus,
 * popovers), and the most raised of what lies on them: a hovered row, fields and chips, a row
 * selected in the accent colour.
 */
export function textBackdrops(theme: ThemeDef): string[] {
  const c = theme.colors;
  const dark = theme.scheme === 'dark';
  // A floating layer (--glass-pop): the panel lifted with white on dark themes, the panel
  // itself on light ones.
  const pop = dark ? mix(c.panel, '#ffffff', 0.07) : c.panel;
  const raised = (under: string) => (dark ? mix(under, '#ffffff', 0.13) : mix(under, c.text, 0.1));
  return [c.bg, c.panel, pop].flatMap((under) => [
    under,
    mix(under, c.text, 0.08),
    raised(under),
    mix(under, c.accent, 0.14),
  ]);
}

/**
 * `fg`, made lighter or darker only as far as it takes to keep normal text readable (WCAG AA,
 * 4.5:1) on every backdrop, so a theme's subtle, accent and status text stays readable on
 * raised surfaces too, not only on its background.
 */
function readable(fg: string, on: string[]): string {
  const worst = on.reduce((w, b) => (contrast(fg, b) < contrast(fg, w) ? b : w));
  return ensureContrast(fg, worst, 4.5);
}

/** Of white and the theme's darkest colour, the one that reads better on a `fill`. */
function onFill(fill: string, theme: ThemeDef): string {
  const c = theme.colors;
  const darkest = theme.scheme === 'dark' ? c.bg : c.text;
  return contrast('#ffffff', fill) >= contrast(darkest, fill) ? '#ffffff' : darkest;
}

/**
 * How the theme's faces are set: titles wide and heavy in the bundled Archivo, otherwise at
 * their normal width in a semibold; body text a touch heavier in Manrope, which runs light.
 */
function typeTokens(theme: ThemeDef): Tokens {
  const wide = WIDE_DISPLAY_FONTS.has(theme.fonts.display);
  return {
    '--display-weight': wide ? '800' : '640',
    '--display-stretch': wide ? '125%' : '100%',
    '--display-tracking': wide ? '-0.01em' : '-0.022em',
    '--ui-weight': theme.fonts.ui === BUNDLED_FONTS.manrope ? '500' : '450',
  };
}

/** The design tokens of `theme`. */
export function themeTokens(theme: ThemeDef): Tokens {
  const c = theme.colors;
  const s = theme.surfaces;
  const dark = theme.scheme === 'dark';
  const solid = s.style === 'solid';
  const t = solid ? 0 : s.translucency;
  const b = s.borders;
  // Hairlines: white on dark themes, the text colour on light ones.
  const ink = dark ? '#ffffff' : c.text;
  // Cards, fields and chips are white washes over what is behind them. Over a busy picture (an
  // effect or an image: bright spots under text) they also cover it with the panel colour,
  // lifted by the same white, so their text stays readable.
  const busy = isBusy(theme);
  const wash = (white: number) =>
    busy
      ? seeThrough(`color-mix(in oklab, ${c.panel}, #ffffff ${pct(white * 100)})`, glass(72, t))
      : `rgb(255 255 255 / ${String(white)})`;
  const glowStrength =
    (dark ? 0.32 : 0.3) *
    (theme.background.kind === 'animated' && theme.background.effect === 'glow'
      ? theme.background.intensity
      : 1);
  const soft = dark ? 0.14 : 0.12;
  const on = textBackdrops(theme);
  // Status text also sits on its own soft tint (badges, notices).
  const status = (x: string) => readable(x, [...on, mix(c.panel, x, soft)]);
  const success = status(c.success);
  const warning = status(c.warning);
  const danger = status(c.danger);
  const info = status(c.info);

  const tokens: Tokens = {
    '--bg': c.bg,
    '--text': c.text,
    '--text-muted': readable(c.textMuted, on),
    '--text-subtle': readable(c.textSubtle, on),
    '--primary': c.primary,
    '--primary-hover': c.primaryHover,
    '--primary-fg': c.primaryFg,
    '--accent': c.accent,
    '--accent-hover': c.accentHover,
    '--accent-fg': c.accentFg,
    '--accent-text': readable(c.accentText, on),
    '--success': success,
    '--success-fg': onFill(success, theme),
    '--success-soft': withAlpha(c.success, soft),
    '--warning': warning,
    '--warning-fg': onFill(warning, theme),
    '--warning-soft': withAlpha(c.warning, soft),
    '--danger': danger,
    '--danger-fg': onFill(danger, theme),
    '--danger-soft': withAlpha(c.danger, dark ? soft : 0.1),
    '--info': info,
    '--info-fg': onFill(info, theme),
    // On merged pull requests' fill (--color-merged in index.css: info with some danger).
    '--merged-fg': onFill(mix(danger, info, 0.55), theme),
    '--info-soft': withAlpha(c.info, dark ? soft : 0.1),
    '--glow-1': rgbTriplet(c.glow[0]),
    '--glow-2': rgbTriplet(c.glow[1]),
    '--glow-strength': String(alpha(glowStrength)),
    '--glass-blur': solid ? '0px' : `${String(s.blur)}px`,
    '--glass-pop-blur': solid ? '0px' : `${String(Math.round(s.blur * 1.27))}px`,
    '--border': withAlpha(ink, alpha((dark ? 0.075 : 0.08) * b)),
    '--border-strong': withAlpha(ink, alpha(0.13 * b)),
    '--border-input': withAlpha(ink, alpha((dark ? 0.15 : 0.16) * b)),
    '--app-font-sans': fontFamily(theme.fonts.ui, 'ui'),
    '--app-font-display': fontFamily(theme.fonts.display, 'display'),
    '--app-font-mono': fontFamily(theme.fonts.mono, 'mono'),
    ...typeTokens(theme),
  };

  if (dark) {
    Object.assign(tokens, {
      '--sidebar': seeThrough(c.panel, glass(45, t)),
      '--surface-1': seeThrough(c.panel, glass(72, t)),
      '--surface-2': wash(0.045),
      '--surface-3': wash(0.075),
      '--surface-4': wash(0.13),
      '--glass-pop': solid
        ? `color-mix(in oklab, ${c.panel} 93%, #ffffff)`
        : 'color-mix(in oklab, var(--bg) 82%, rgb(255 255 255 / 0.18))',
      '--glass-border': withAlpha('#ffffff', alpha(0.1 * b)),
      '--glass-highlight': solid ? 'rgb(255 255 255 / 0.04)' : 'rgb(255 255 255 / 0.08)',
      '--overlay': 'rgb(3 5 8 / 0.5)',
      '--shadow-sm': s.shadows ? '0 1px 2px rgb(0 0 0 / 0.4)' : '0 0 #0000',
      '--shadow': s.shadows
        ? '0 24px 60px -16px rgb(0 0 0 / 0.8), 0 0 0 1px rgb(255 255 255 / 0.09), inset 0 1px 0 0 var(--glass-highlight)'
        : '0 0 0 1px var(--border-strong)',
    } satisfies Tokens);
  } else {
    Object.assign(tokens, {
      '--sidebar': seeThrough(c.panel, glass(42, t)),
      '--surface-1': seeThrough(c.panel, glass(72, t)),
      '--surface-2': seeThrough(c.panel, glass(58, t)),
      '--surface-3': withAlpha(c.text, 0.05),
      '--surface-4': withAlpha(c.text, 0.1),
      '--glass-pop': seeThrough(c.panel, solid ? 100 : 86),
      '--glass-border': solid ? withAlpha(c.text, alpha(0.1 * b)) : 'rgb(255 255 255 / 0.75)',
      '--glass-highlight': solid ? 'rgb(255 255 255 / 0.6)' : 'rgb(255 255 255 / 0.9)',
      '--overlay': withAlpha(c.text, 0.28),
      '--shadow-sm': s.shadows ? `0 1px 2px ${withAlpha(c.text, 0.06)}` : '0 0 #0000',
      '--shadow': s.shadows
        ? `0 20px 50px -20px ${withAlpha(c.text, 0.3)}, 0 0 0 1px var(--border-strong), inset 0 1px 0 0 var(--glass-highlight)`
        : '0 0 0 1px var(--border-strong)',
    } satisfies Tokens);
  }
  return tokens;
}
