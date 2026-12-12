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

export type ImageBackground = Extract<Background, { kind: 'image' }>;

/** Layers drawn over the background. */
export interface ThemeOverlay {
  /** Darkened edges, 0–1. */
  vignette: number;
  /** Film grain, 0–1. */
  grain: number;
  /**
   * Animated and gradient backgrounds are kept dark enough (light themes: light enough) for the
   * theme's text to keep a contrast of 4.5:1 over them, wherever it lies.
   */
  readable: boolean;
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
   * `opacity`, over the terminal's pane (a panel of the frame, which glass surfaces let the
   * background show through). `transparent`: the app background only, as it is: the pane is
   * left clear too (no panel colour, no frost), so only the picture's own blur and dim apply.
   */
  backdrop: TerminalBackdrop;
  /** Opacity of a tinted backdrop, 0–1. */
  opacity: number;
  /** Cursor colour; the accent when not set. */
  cursor: string | null;
  /**
   * Contrast the terminal keeps text at, for its own palette and a scheme chosen over it: 1
   * (the palette as it is) – 7. Dim text keeps 3:1, never more than this.
   */
  minimumContrast: number;
}

/** The kinds of code the editor colours: each can have its own colour, bold and italic. */
export const SYNTAX_TOKENS = [
  'comment',
  'keyword',
  'string',
  'number',
  'constant',
  'type',
  'function',
  'variable',
  'parameter',
  'property',
  'tag',
  'attribute',
  'regexp',
  'operator',
  'punctuation',
  'invalid',
] as const;

export type SyntaxToken = (typeof SYNTAX_TOKENS)[number];

export interface SyntaxStyle {
  /** The colour; from the syntax base (`ThemeEditor.syntax`) when not set. */
  color: string | null;
  bold: boolean;
  italic: boolean;
}

/** The editor's own colours: derived from the theme when not set. */
export const EDITOR_COLORS = [
  'background',
  'cursor',
  'selection',
  'lineHighlight',
  'lineNumber',
  'activeLineNumber',
  'indentGuide',
  'findMatch',
  'bracketMatch',
] as const;

export type EditorColor = (typeof EDITOR_COLORS)[number];

export interface ThemeEditor {
  /** Where syntax colours come from: the terminal's colour scheme, or the app's colours. */
  syntax: 'terminal' | 'app';
  tokens: Record<SyntaxToken, SyntaxStyle>;
  /** What is behind the code: as behind the terminal's text, or the editor's own. */
  backdrop: 'terminal' | TerminalBackdrop;
  /** Opacity of a tinted backdrop, 0–1. */
  opacity: number;
  /** Colours of `#rrggbb` (see-through ones get a fitting alpha) or `#rrggbbaa`. */
  colors: Record<EditorColor, string | null>;
  /** The six colours of nested bracket pairs; from the syntax base when not set. */
  brackets: string[] | null;
}

/** Comments and parameters in italics, everything else in the syntax base's colours. */
export const DEFAULT_EDITOR: ThemeEditor = {
  syntax: 'terminal',
  tokens: Object.fromEntries(
    SYNTAX_TOKENS.map((k) => [
      k,
      { color: null, bold: false, italic: k === 'comment' || k === 'parameter' },
    ]),
  ) as Record<SyntaxToken, SyntaxStyle>,
  backdrop: 'terminal',
  opacity: 0.5,
  colors: Object.fromEntries(EDITOR_COLORS.map((k) => [k, null])) as Record<
    EditorColor,
    string | null
  >,
  brackets: null,
};

/** A fresh copy of the default editor colours (themes must not share the object). */
export function defaultEditor(): ThemeEditor {
  return structuredClone(DEFAULT_EDITOR);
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
  editor: ThemeEditor;
}

/**
 * Fonts bundled with the app (always available, before unlock too): `ui`, `display` and `mono`
 * are the default theme's; Manrope and Archivo are Pulse's.
 */
export const BUNDLED_FONTS = {
  ui: 'Inter Variable',
  display: 'Inter Variable',
  mono: 'JetBrains Mono',
  manrope: 'Manrope Variable',
  archivo: 'Archivo Variable',
} as const;

/**
 * Display faces drawn wide and heavy (`font-display`): the bundled Archivo, whose width axis
 * the titles use. Every other face is set at its normal width, in a lighter weight.
 */
export const WIDE_DISPLAY_FONTS: ReadonlySet<string> = new Set([BUNDLED_FONTS.archivo]);

/** Prefix of a reference to an imported asset (font or image). */
export const ASSET_PREFIX = 'asset:';

export function assetId(ref: string): string | null {
  return ref.startsWith(ASSET_PREFIX) ? ref.slice(ASSET_PREFIX.length) : null;
}

/** Whether `theme`'s background is the imported image `id`. */
export function usesImage(
  theme: ThemeDef,
  id: string,
): theme is ThemeDef & { background: ImageBackground } {
  return theme.background.kind === 'image' && assetId(theme.background.asset) === id;
}

/** Whether the theme moves (an animated background). */
export function isAnimated(theme: ThemeDef): boolean {
  return theme.background.kind === 'animated';
}

/**
 * Whether the background is busy: an effect or an image, with bright spots and patterns under
 * text (the glow and gradients are soft). Surfaces then cover it more, and text straight on it
 * gets a halo (`on-backdrop`).
 */
export function isBusy(theme: ThemeDef): boolean {
  const b = theme.background;
  return (b.kind === 'animated' && b.effect !== 'glow') || b.kind === 'image';
}

/** Whether the theme is flat: solid surfaces over a plain colour. */
export function isFlat(theme: ThemeDef): boolean {
  return theme.surfaces.style === 'solid' && theme.background.kind === 'solid';
}

/**
 * The theme's text colours that lie straight on its background picture (the lock screen, the
 * window's frame): body, secondary and accent text. `overlay.readable` keeps them at 4.5:1.
 */
export function readableTexts(theme: ThemeDef): string[] {
  const c = theme.colors;
  return [c.text, c.textMuted, c.accentText];
}
