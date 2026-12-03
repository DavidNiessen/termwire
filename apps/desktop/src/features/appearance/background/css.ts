// SPDX-License-Identifier: GPL-3.0-or-later
/** The CSS of the background layers: colours, gradients, images and overlays. */
import type { CSSProperties } from 'react';

import { limitLuminance, luminanceLimits, withAlpha } from '../color';
import type { GradientStop, ThemeDef } from '../model';

function stopList(stops: GradientStop[]): string {
  return stops.map((s) => `${s.color} ${String(s.at)}%`).join(', ');
}

/** A CSS gradient of `type`. */
export function gradientCss(
  type: 'linear' | 'radial' | 'conic',
  angle: number,
  stops: GradientStop[],
): string {
  switch (type) {
    case 'radial':
      return `radial-gradient(120% 120% at 30% 15%, ${stopList(stops)})`;
    case 'conic':
      return `conic-gradient(from ${String(angle)}deg at 50% 50%, ${stopList(stops)})`;
    default:
      return `linear-gradient(${String(angle)}deg, ${stopList(stops)})`;
  }
}

/**
 * Soft light in the effect's colours: the glow of previews, and what an animated background
 * shows until (or instead of, without WebGL) its canvas draws.
 */
export function glowCss(colors: string[], bg: string, strength = 0.4): string {
  const [a = bg, b = a, c] = colors;
  return [
    `radial-gradient(70% 80% at 12% 0%, ${withAlpha(a, strength)}, transparent 70%)`,
    `radial-gradient(70% 80% at 100% 100%, ${withAlpha(b, strength * 0.8)}, transparent 70%)`,
    ...(c
      ? [`radial-gradient(45% 50% at 60% 45%, ${withAlpha(c, strength * 0.4)}, transparent 70%)`]
      : []),
    bg,
  ].join(', ');
}

/** The bottom layer: colour, gradient or image (`image`: its URL once loaded). */
export function backgroundCss(
  theme: ThemeDef,
  image: string | null,
  preview = false,
): CSSProperties {
  const bg = theme.colors.bg;
  const b = theme.background;
  switch (b.kind) {
    case 'gradient': {
      // Kept readable like animated backgrounds (see `ThemeOverlay.readable`).
      const limits = theme.overlay.readable
        ? luminanceLimits(theme.colors.text, theme.colors.textMuted, bg)
        : null;
      const stops = limits
        ? b.stops.map((s) => ({ ...s, color: limitLuminance(s.color, limits) }))
        : b.stops;
      return { background: `${gradientCss(b.type, b.angle, stops)}, ${bg}` };
    }
    case 'image': {
      if (!image) return { background: bg };
      const dim =
        theme.scheme === 'dark'
          ? `rgb(0 0 0 / ${String(b.dim)})`
          : `rgb(255 255 255 / ${String(b.dim)})`;
      const blur = preview ? b.blur / 4 : b.blur;
      return {
        backgroundColor: bg,
        backgroundImage: `linear-gradient(${dim}, ${dim}), url("${image}")`,
        backgroundSize: b.fit === 'tile' ? 'auto' : b.fit,
        backgroundRepeat: b.fit === 'tile' ? 'repeat' : 'no-repeat',
        backgroundPosition: 'center',
        ...(blur > 0 ? { filter: `blur(${String(blur)}px)`, inset: `-${String(blur * 2)}px` } : {}),
      };
    }
    case 'animated':
      if (b.effect === 'glow') {
        return { background: preview ? glowCss(b.colors, bg, 0.45 * b.intensity) : bg };
      }
      return { background: glowCss(b.colors, bg, 0.3 * b.intensity) };
    default:
      return { background: bg };
  }
}

/** Film grain: SVG noise, tiled. */
const GRAIN =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 0.5 0 0 0 0 0.5 0 0 0 0 0.5 0 0 0 1 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E\")";

/** The vignette and grain layers over the background (absent when off). */
export function overlayStyles(theme: ThemeDef): CSSProperties[] {
  const { vignette, grain } = theme.overlay;
  const dark = theme.scheme === 'dark';
  const out: CSSProperties[] = [];
  if (vignette > 0) {
    out.push({
      backgroundImage: `radial-gradient(ellipse at center, transparent 45%, rgb(${dark ? '0 0 0' : '40 40 50'} / ${String(vignette * (dark ? 0.85 : 0.35))}) 100%)`,
    });
  }
  if (grain > 0) {
    out.push({
      backgroundImage: GRAIN,
      opacity: grain * (dark ? 0.5 : 0.35),
      mixBlendMode: dark ? 'overlay' : 'multiply',
    });
  }
  return out;
}
