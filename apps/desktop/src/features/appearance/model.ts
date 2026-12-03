// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Themes: everything about how Termwire looks, in one JSON-serialisable object. A theme has one
 * colour scheme (dark or light); a dark and a light theme can name each other as their `pair`,
 * so picking one in "System" mode fills both slots.
 *
 * A theme sets the app's colours and surfaces, the background behind the window (a colour, a
 * gradient, an image or an animated effect), the fonts, and the terminal's colours. Terminal
 * and editor settings can override its terminal colours and fonts (see appearance/resolve.ts).
 *
 * Themes are validated (appearance/validate.ts) whenever they come from outside: imports,
 * storage and sync.
 */

/** Version of the theme format. Bump it (and migrate in validate.ts) on incompatible changes. */
export const THEME_SCHEMA = 1;

export type Scheme = 'dark' | 'light';

/** The colours of a theme, all hex. Derived tokens (soft tints, hovers…) come from these. */
export interface ThemeColors {
  /** The window background. */
  bg: string;
  /** What panels (sidebar, titlebar, panes) are tinted with. */
  panel: string;
  text: string;
  textMuted: string;
  textSubtle: string;
  /** Primary buttons. */
  primary: string;
  primaryHover: string;
  primaryFg: string;
  accent: string;
  accentHover: string;
  /** Text on the accent colour. */
  accentFg: string;
  /** The accent used as text (links, selected icons): readable on the background. */
  accentText: string;
  success: string;
  warning: string;
  danger: string;
  info: string;
  /** The two colours of the glow and the theme's previews. */
  glow: [string, string];
}

export type SurfaceStyle = 'glass' | 'solid';

/** How panels, cards and menus are drawn. */
export interface ThemeSurfaces {
  /** Frosted glass over the background, or flat opaque panels. */
  style: SurfaceStyle;
  /** How much of the background shows through glass panels (0 opaque … 1 the default). */
  translucency: number;
  /** Blur of glass panels, in px. */
  blur: number;
  /** Strength of borders and hairlines (0.5 subtle … 2 strong; 1 the default). */
  borders: number;
  /** Drop shadows under floating layers. */
  shadows: boolean;
}

export interface GradientStop {
  color: string;
  /** Position, 0–100 (%). */
  at: number;
}

export type GradientType = 'linear' | 'radial' | 'conic';

/** Animated effects. See appearance/background/effects.ts for what each one draws. */
export const EFFECTS = [
  'glow',
  'smoke',
  'pixel',
  'halftone',
  'topo',
  'plasma',
  'synthgrid',
  'starfield',
  'rain',
  'constellation',
] as const;

export type EffectId = (typeof EFFECTS)[number];

export type ImageFit = 'cover' | 'contain' | 'tile';

export type Background =
  | { kind: 'solid' }
  | { kind: 'gradient'; type: GradientType; angle: number; stops: GradientStop[] }
  | {
      kind: 'image';
      /** An imported image (`asset:<id>`, see appearance/assets.ts). */
      asset: string;
      fit: ImageFit;
      /** Blur in px. */
      blur: number;
      /** How much darker (dark themes) or lighter (light themes), 0–1. */
      dim: number;
    }
  | {
      kind: 'animated';
      effect: EffectId;
      /** 2–4 colours the effect is drawn in. */
      colors: string[];
      /** 0.1 (slow) – 3 (fast); 1 is the effect's own pace. */
      speed: number;
      /** 0–2; 1 is the effect's own strength. */
      intensity: number;
      /** 0.25 – 4: size of the effect's features. */
      scale: number;
      /** 0–1: how many particles, stars, drops… (effects that have them). */
      density: number;
    };

export type BackgroundKind = Background['kind'];

export type AnimatedBackground = Extract<Background, { kind: 'animated' }>;

/** Layers drawn over the background. */
export interface ThemeOverlay {
  /** Darkened edges, 0–1. */
  vignette: number;
  /** Film grain, 0–1. */
  grain: number;
}

/**
 * A font: the name of a font family installed on the device or bundled with the app, or an
 * imported font file (`asset:<id>`).
 */
export type FontRef = string;

export interface ThemeFonts {
  /** Text of the interface. */
  ui: FontRef;
  /** Page titles and the wordmark. */
  display: FontRef;
  /** Terminal and editor (unless their settings name another font). */
  mono: FontRef;
}

/** The sixteen ANSI colours and the basics of a terminal colour scheme. */
export interface TerminalPalette {
  background: string;
  foreground: string;
  cursor: string;
  selection: string;
  /** black, red, green, yellow, blue, magenta, cyan, white. */
  ansi: string[];
  /** The bright variants, same order. */
  bright: string[];
}

/** What sits behind the terminal text. */
export type TerminalBackdrop = 'transparent' | 'tinted' | 'solid';

export interface ThemeTerminal {
  /** A built-in terminal colour scheme (features/terminal/themes.ts) or one of its own. */
  palette: string | TerminalPalette;
  /**
   * `solid`: the palette's background. `tinted`: a darker shade of it, see-through by
   * `opacity`, over the app background. `transparent`: the app background only.
   */
  backdrop: TerminalBackdrop;
  /** Opacity of a tinted backdrop, 0–1. */
  opacity: number;
  /** Cursor colour; the accent when not set. */
  cursor: string | null;
  /** Contrast xterm keeps text at, 1 (the palette as is) – 7. */
  minimumContrast: number;
}

export interface ThemeDef {
  schema: typeof THEME_SCHEMA;
  id: string;
  name: string;
  author?: string | undefined;
  description?: string | undefined;
  scheme: Scheme;
  /** The theme for the other scheme, if there is one. */
  pair?: string | undefined;
  /** The theme this one was copied from (custom themes). */
  basedOn?: string | undefined;
  colors: ThemeColors;
  surfaces: ThemeSurfaces;
  background: Background;
  overlay: ThemeOverlay;
  fonts: ThemeFonts;
  terminal: ThemeTerminal;
}

/** Fonts bundled with the app (always available, before unlock too). */
export const BUNDLED_FONTS = {
  ui: 'Manrope Variable',
  display: 'Archivo Variable',
  mono: 'JetBrains Mono',
} as const;

/** Prefix of a reference to an imported asset (font or image). */
export const ASSET_PREFIX = 'asset:';

export function assetId(ref: string): string | null {
  return ref.startsWith(ASSET_PREFIX) ? ref.slice(ASSET_PREFIX.length) : null;
}

/** Whether the theme moves (an animated background). */
export function isAnimated(theme: ThemeDef): boolean {
  return theme.background.kind === 'animated';
}

/** Whether the theme is flat: solid surfaces over a plain colour. */
export function isFlat(theme: ThemeDef): boolean {
  return theme.surfaces.style === 'solid' && theme.background.kind === 'solid';
}
