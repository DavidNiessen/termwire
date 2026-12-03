// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * From a theme to the design tokens the interface is styled with: the CSS custom properties
 * of styles/index.css (`--bg`, `--surface-1`, `--accent`…). Components only ever use those
 * names, so a theme restyles everything by setting them on <html> (appearance/apply.ts).
 *
 * The recipes are those of the "Pulse" design: with the default theme (Pulse · Iris) every
 * token comes out as the stylesheet's own values.
 */
import { rgbTriplet, withAlpha } from './color';
import { assetId, isBusy, type FontRef, type ThemeDef } from './model';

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
      : "'Manrope Variable', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
  return `"${name}", ${fallback}`;
}

/** The family name an imported font file is registered under. */
export function assetFontFamily(id: string): string {
  return `termwire-font-${id}`;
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

  const tokens: Tokens = {
    '--bg': c.bg,
    '--text': c.text,
    '--text-muted': c.textMuted,
    '--text-subtle': c.textSubtle,
    '--primary': c.primary,
    '--primary-hover': c.primaryHover,
    '--primary-fg': c.primaryFg,
    '--accent': c.accent,
    '--accent-hover': c.accentHover,
    '--accent-fg': c.accentFg,
    '--accent-text': c.accentText,
    '--success': c.success,
    '--success-soft': withAlpha(c.success, soft),
    '--warning': c.warning,
    '--warning-soft': withAlpha(c.warning, soft),
    '--danger': c.danger,
    '--danger-soft': withAlpha(c.danger, dark ? soft : 0.1),
    '--info': c.info,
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
      '--titlebar-bg': seeThrough(c.panel, glass(35, t)),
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
      '--titlebar-bg': seeThrough(c.panel, glass(35, t)),
    } satisfies Tokens);
  }
  return tokens;
}
