// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Validates and normalises themes that come from outside: imported files, pasted JSON, the
 * vault and sync. Unknown fields are dropped, numbers are clamped, colours must be hex, and
 * anything missing or invalid takes the value of the default theme of the same scheme. Only a
 * theme without a usable name, or of a newer format, is refused.
 */
import { isHex } from './color';
import {
  ASSET_PREFIX,
  EDITOR_COLORS,
  SYNTAX_TOKENS,
  assetId,
  EFFECTS,
  THEME_SCHEMA,
  type Background,
  type EffectId,
  type GradientStop,
  type Scheme,
  type TerminalPalette,
  type ThemeColors,
  type ThemeDef,
  type ThemeEditor,
  type ThemeFonts,
  type ThemeOverlay,
  type ThemeSurfaces,
  type ThemeTerminal,
} from './model';

export class ThemeError extends Error {}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function num(v: unknown, fallback: number, min: number, max: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
}

function color(v: unknown, fallback: string): string {
  return isHex(v) ? v.toLowerCase() : fallback;
}

function oneOf<T extends string>(v: unknown, options: readonly T[], fallback: T): T {
  return options.includes(v as T) ? (v as T) : fallback;
}

/** Plain text of at most `max` characters, without control characters. */
function text(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  // eslint-disable-next-line no-control-regex
  const clean = v.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return clean ? clean.slice(0, max) : undefined;
}

/** Ids: lower-case letters, digits and dashes. */
export function slug(v: string): string {
  return (
    v
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'theme'
  );
}

function id(v: unknown): string | undefined {
  const t = text(v, 64);
  return t && /^[a-z0-9][a-z0-9-]*$/.test(t) ? t : undefined;
}

/** A font: a family name (letters, digits, spaces and a few marks) or an asset reference. */
function font(v: unknown, fallback: string): string {
  const t = text(v, 80);
  if (!t) return fallback;
  if (t.startsWith(ASSET_PREFIX)) {
    return /^[a-z0-9-]{1,40}$/.test(t.slice(ASSET_PREFIX.length)) ? t : fallback;
  }
  return /^[\p{L}\p{N} ._-]+$/u.test(t) ? t : fallback;
}

function colors(v: unknown, d: ThemeColors): ThemeColors {
  const o = isObj(v) ? v : {};
  const glow = Array.isArray(o.glow) ? o.glow : [];
  return {
    bg: color(o.bg, d.bg),
    panel: color(o.panel, isHex(o.bg) && d.panel === d.bg ? o.bg.toLowerCase() : d.panel),
    text: color(o.text, d.text),
    textMuted: color(o.textMuted, d.textMuted),
    textSubtle: color(o.textSubtle, d.textSubtle),
    primary: color(o.primary, d.primary),
    primaryHover: color(o.primaryHover, color(o.primary, d.primaryHover)),
    primaryFg: color(o.primaryFg, d.primaryFg),
    accent: color(o.accent, d.accent),
    accentHover: color(o.accentHover, color(o.accent, d.accentHover)),
    accentFg: color(o.accentFg, d.accentFg),
    accentText: color(o.accentText, color(o.accent, d.accentText)),
    success: color(o.success, d.success),
    warning: color(o.warning, d.warning),
    danger: color(o.danger, d.danger),
    info: color(o.info, d.info),
    glow: [color(glow[0], d.glow[0]), color(glow[1], d.glow[1])],
  };
}

function surfaces(v: unknown, d: ThemeSurfaces): ThemeSurfaces {
  const o = isObj(v) ? v : {};
  return {
    style: oneOf(o.style, ['glass', 'solid'] as const, d.style),
    translucency: num(o.translucency, d.translucency, 0, 1),
    blur: num(o.blur, d.blur, 0, 60),
    borders: num(o.borders, d.borders, 0, 3),
    shadows: typeof o.shadows === 'boolean' ? o.shadows : d.shadows,
  };
}

function stops(v: unknown, fallback: string): GradientStop[] {
  const list = Array.isArray(v) ? v.slice(0, 8) : [];
  const out = list.filter(isObj).map((s) => ({
    color: color(s.color, fallback),
    at: num(s.at, 0, 0, 100),
  }));
  if (out.length >= 2) return out.sort((a, b) => a.at - b.at);
  return [
    { color: fallback, at: 0 },
    { color: fallback, at: 100 },
  ];
}

function background(v: unknown, d: Background, c: ThemeColors): Background {
  if (!isObj(v)) return d;
  switch (v.kind) {
    case 'solid':
      return { kind: 'solid' };
    case 'gradient':
      return {
        kind: 'gradient',
        type: oneOf(v.type, ['linear', 'radial', 'conic'] as const, 'linear'),
        angle: num(v.angle, 160, 0, 360),
        stops: stops(v.stops, c.bg),
      };
    case 'image': {
      // No image yet (just switched to an image background): kept, it shows the colour.
      const asset = text(v.asset, 60) ?? '';
      if (asset && !/^[a-z0-9-]{1,40}$/.test(assetId(asset) ?? '')) return d;
      return {
        kind: 'image',
        asset,
        fit: oneOf(v.fit, ['cover', 'contain', 'tile'] as const, 'cover'),
        blur: num(v.blur, 0, 0, 60),
        dim: num(v.dim, 0.3, 0, 1),
      };
    }
    case 'animated': {
      const list = (Array.isArray(v.colors) ? v.colors : []).filter(isHex).slice(0, 4);
      return {
        kind: 'animated',
        effect: oneOf<EffectId>(v.effect, EFFECTS, 'glow'),
        colors: (list.length >= 2 ? list : [...c.glow]).map((x) => x.toLowerCase()),
        speed: num(v.speed, 1, 0.1, 3),
        intensity: num(v.intensity, 1, 0, 2),
        scale: num(v.scale, 1, 0.25, 4),
        density: num(v.density, 0.5, 0, 1),
      };
    }
    default:
      return d;
  }
}

function overlay(v: unknown, d: ThemeOverlay): ThemeOverlay {
  const o = isObj(v) ? v : {};
  return {
    vignette: num(o.vignette, d.vignette, 0, 1),
    grain: num(o.grain, d.grain, 0, 1),
    readable: typeof o.readable === 'boolean' ? o.readable : d.readable,
  };
}

function fonts(v: unknown, d: ThemeFonts): ThemeFonts {
  const o = isObj(v) ? v : {};
  return { ui: font(o.ui, d.ui), display: font(o.display, d.display), mono: font(o.mono, d.mono) };
}

function eight(v: unknown, fallback: string[]): string[] {
  const list = Array.isArray(v) ? v : [];
  return fallback.map((f, i) => color(list[i], f));
}

export function palette(v: unknown, d: TerminalPalette): TerminalPalette {
  const o = isObj(v) ? v : {};
  return {
    background: color(o.background, d.background),
    foreground: color(o.foreground, d.foreground),
    cursor: color(o.cursor, color(o.foreground, d.cursor)),
    selection: color(o.selection, d.selection),
    ansi: eight(o.ansi, d.ansi),
    bright: eight(o.bright, d.bright),
  };
}

function terminal(v: unknown, d: ThemeTerminal, fallbackPalette: TerminalPalette): ThemeTerminal {
  const o = isObj(v) ? v : {};
  let pal: ThemeTerminal['palette'] = d.palette;
  if (typeof o.palette === 'string') pal = id(o.palette) ?? d.palette;
  else if (isObj(o.palette)) pal = palette(o.palette, fallbackPalette);
  return {
    palette: pal,
    backdrop: oneOf(o.backdrop, ['transparent', 'tinted', 'solid'] as const, d.backdrop),
    opacity: num(o.opacity, d.opacity, 0, 1),
    cursor: o.cursor === null ? null : isHex(o.cursor) ? o.cursor.toLowerCase() : d.cursor,
    minimumContrast: num(o.minimumContrast, d.minimumContrast, 1, 7),
  };
}

function editor(v: unknown, d: ThemeEditor): ThemeEditor {
  const o = isObj(v) ? v : {};
  const tokens = isObj(o.tokens) ? o.tokens : {};
  const colorsIn = isObj(o.colors) ? o.colors : {};
  const optional = (x: unknown, fallback: string | null) =>
    x === null ? null : isHex(x) ? x.toLowerCase() : fallback;
  const brackets = Array.isArray(o.brackets) ? o.brackets.filter(isHex).slice(0, 6) : null;
  return {
    syntax: oneOf(o.syntax, ['terminal', 'app'] as const, d.syntax),
    tokens: Object.fromEntries(
      SYNTAX_TOKENS.map((k) => {
        const t = isObj(tokens[k]) ? tokens[k] : {};
        const def = d.tokens[k];
        return [
          k,
          {
            color: optional(t.color, def.color),
            bold: typeof t.bold === 'boolean' ? t.bold : def.bold,
            italic: typeof t.italic === 'boolean' ? t.italic : def.italic,
          },
        ];
      }),
    ) as ThemeEditor['tokens'],
    backdrop: oneOf(
      o.backdrop,
      ['terminal', 'transparent', 'tinted', 'solid'] as const,
      d.backdrop,
    ),
    opacity: num(o.opacity, d.opacity, 0, 1),
    colors: Object.fromEntries(
      EDITOR_COLORS.map((k) => [k, optional(colorsIn[k], d.colors[k])]),
    ) as ThemeEditor['colors'],
    brackets:
      o.brackets === null
        ? null
        : brackets?.length === 6
          ? brackets.map((x) => x.toLowerCase())
          : d.brackets,
  };
}

/**
 * A valid theme from `input`, or a ThemeError. `defaults` gives the default theme of a
 * scheme: missing values come from it.
 */
export function normalizeTheme(
  input: unknown,
  defaults: (scheme: Scheme) => ThemeDef,
  fallbackPalette: TerminalPalette,
): ThemeDef {
  if (!isObj(input)) throw new ThemeError('A theme must be a JSON object.');
  const schema = input.schema ?? THEME_SCHEMA;
  if (typeof schema !== 'number' || schema > THEME_SCHEMA) {
    throw new ThemeError('This theme was made for a newer version of Termwire.');
  }
  const name = text(input.name, 60);
  if (!name) throw new ThemeError('The theme has no name.');
  const scheme = oneOf(input.scheme, ['dark', 'light'] as const, 'dark');
  const d = defaults(scheme);
  const c = colors(input.colors, d.colors);
  return {
    schema: THEME_SCHEMA,
    id: id(input.id) ?? slug(name),
    name,
    ...(text(input.author, 60) ? { author: text(input.author, 60) } : {}),
    ...(text(input.description, 240) ? { description: text(input.description, 240) } : {}),
    scheme,
    ...(id(input.pair) ? { pair: id(input.pair) } : {}),
    ...(id(input.basedOn) ? { basedOn: id(input.basedOn) } : {}),
    colors: c,
    surfaces: surfaces(input.surfaces, d.surfaces),
    background: background(input.background, d.background, c),
    overlay: overlay(input.overlay, d.overlay),
    fonts: fonts(input.fonts, d.fonts),
    terminal: terminal(input.terminal, d.terminal, fallbackPalette),
    editor: editor(input.editor, d.editor),
  };
}
