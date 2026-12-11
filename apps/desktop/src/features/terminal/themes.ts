// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Terminal color schemes. "Basalt", "Pulse", "Midnight", "Daylight", "Ember" and "Glacier" are
 * originals of this project; the others reproduce the published palettes of their (MIT-licensed)
 * upstream themes. "Basalt" is the default theme's (drawn in the colour of its panes); "Pulse"
 * follows the app theme: see themeColors.
 */
import type { ITheme } from '@xterm/xterm';

import { mix } from '@/features/appearance/color';
import type { TerminalBackdrop, TerminalPalette, ThemeDef } from '@/features/appearance/model';

import { palette as fullPalette, type ColourScheme } from './blockView/snapshot';
import { DEFAULT_MINIMUM_CONTRAST } from './contrast';

export interface TerminalTheme {
  id: string;
  name: string;
  dark: boolean;
  colors: ITheme;
}

type Eight = [string, string, string, string, string, string, string, string];

function palette(
  id: string,
  name: string,
  dark: boolean,
  base: { background: string; foreground: string; cursor?: string; selection: string },
  ansi: Eight,
  bright: Eight,
): TerminalTheme {
  const [black, red, green, yellow, blue, magenta, cyan, white] = ansi;
  const [bBlack, bRed, bGreen, bYellow, bBlue, bMagenta, bCyan, bWhite] = bright;
  return {
    id,
    name,
    dark,
    colors: {
      background: base.background,
      foreground: base.foreground,
      cursor: base.cursor ?? base.foreground,
      cursorAccent: base.background,
      selectionBackground: base.selection,
      black,
      red,
      green,
      yellow,
      blue,
      magenta,
      cyan,
      white,
      brightBlack: bBlack,
      brightRed: bRed,
      brightGreen: bGreen,
      brightYellow: bYellow,
      brightBlue: bBlue,
      brightMagenta: bMagenta,
      brightCyan: bCyan,
      brightWhite: bWhite,
    },
  };
}

/** The default scheme: see-through and following the app theme's light/dark mode and accent. */
export const PULSE_THEME = 'pulse';

export const TERMINAL_THEMES: TerminalTheme[] = [
  palette(
    'basalt',
    'Basalt',
    true,
    { background: '#15171c', foreground: '#d9dce1', cursor: '#a594ff', selection: '#a594ff40' },
    ['#272a31', '#f2777a', '#6fd08c', '#f0c35e', '#6fa8ff', '#b49cff', '#5fd4dc', '#c9ccd2'],
    ['#5d636e', '#ff8f91', '#8be3a5', '#ffd57e', '#8fbcff', '#c9b6ff', '#7fe4ea', '#f3f4f6'],
  ),
  palette(
    'basalt-light',
    'Basalt Light',
    false,
    { background: '#fbfbfc', foreground: '#2a2e36', cursor: '#5b47e0', selection: '#5b47e030' },
    ['#2a2e36', '#c8323c', '#1c7d45', '#99650c', '#2a5fd0', '#7a45d6', '#0f7685', '#8b909a'],
    ['#5d626c', '#da3d47', '#21894d', '#a66f10', '#356ce0', '#8a55e6', '#13849a', '#c5c9d0'],
  ),
  palette(
    PULSE_THEME,
    'Pulse',
    true,
    { background: '#00000000', foreground: '#e4e2ee', selection: '#ffffff30' },
    ['#1d1b28', '#f75b6b', '#31d78c', '#fbbb2d', '#6494fc', '#ad82fb', '#22d1e6', '#cbc8da'],
    ['#55516c', '#fd7881', '#4eeb9f', '#fecc6d', '#81a9fc', '#bc9dfc', '#47e5fa', '#f6f5fb'],
  ),
  palette(
    'midnight',
    'Midnight',
    true,
    { background: '#0d1017', foreground: '#d8dcea', cursor: '#8b8ff8', selection: '#2a3150' },
    ['#1a1e2b', '#f75b6b', '#31d78c', '#fbbb2d', '#5a8cfc', '#aa6ef3', '#1ecbdd', '#c9cee0'],
    ['#4a5270', '#fd7881', '#4eeb9f', '#fecc6d', '#7ca5fc', '#be90fc', '#42e2f5', '#f4f6fb'],
  ),
  palette(
    'daylight',
    'Daylight',
    false,
    { background: '#fbfbfd', foreground: '#2a3042', cursor: '#4f46e5', selection: '#d9dcf7' },
    ['#2a3042', '#cc243d', '#0f7e40', '#a0660d', '#2456d3', '#7a31ca', '#107589', '#9aa1b5'],
    ['#5b6276', '#dd2b44', '#0e8444', '#a56a0f', '#2f63e5', '#883fdc', '#0f7f94', '#c9cdd9'],
  ),
  palette(
    'ember',
    'Ember (production)',
    true,
    { background: '#1a0d0f', foreground: '#f1d9d9', cursor: '#ff6b6b', selection: '#4a1f24' },
    ['#2a1518', '#fc4e51', '#87d357', '#f7ae22', '#6e9bfc', '#e078d3', '#36d4cf', '#e6cfcf'],
    ['#5c3338', '#fd7a75', '#9ce66f', '#fec671', '#86acfc', '#f28ee4', '#5be7e2', '#fff0f0'],
  ),
  palette(
    'glacier',
    'Glacier',
    true,
    { background: '#0b1418', foreground: '#d4e7ee', cursor: '#56d6f0', selection: '#1d3a45' },
    ['#142229', '#f55d6e', '#21d39d', '#ecbd43', '#449efc', '#a27ef7', '#25d3f2', '#c8dbe2'],
    ['#3b5864', '#fd7b85', '#4de7b2', '#fcce5c', '#6fb2fc', '#b59bfd', '#67e3fd', '#f2fbfe'],
  ),
  palette(
    'dracula',
    'Dracula',
    true,
    { background: '#282a36', foreground: '#f8f8f2', selection: '#44475a' },
    ['#21222c', '#ff5555', '#50fa7b', '#f1fa8c', '#bd93f9', '#ff79c6', '#8be9fd', '#f8f8f2'],
    ['#6272a4', '#ff6e6e', '#69ff94', '#ffffa5', '#d6acff', '#ff92df', '#a4ffff', '#ffffff'],
  ),
  palette(
    'nord',
    'Nord',
    true,
    { background: '#2e3440', foreground: '#d8dee9', selection: '#434c5e' },
    ['#3b4252', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#88c0d0', '#e5e9f0'],
    ['#4c566a', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#8fbcbb', '#eceff4'],
  ),
  palette(
    'gruvbox-dark',
    'Gruvbox Dark',
    true,
    { background: '#282828', foreground: '#ebdbb2', selection: '#504945' },
    ['#282828', '#cc241d', '#98971a', '#d79921', '#458588', '#b16286', '#689d6a', '#a89984'],
    ['#928374', '#fb4934', '#b8bb26', '#fabd2f', '#83a598', '#d3869b', '#8ec07c', '#ebdbb2'],
  ),
  palette(
    'gruvbox-light',
    'Gruvbox Light',
    false,
    { background: '#fbf1c7', foreground: '#3c3836', selection: '#ebdbb2' },
    ['#fbf1c7', '#cc241d', '#98971a', '#d79921', '#458588', '#b16286', '#689d6a', '#7c6f64'],
    ['#928374', '#9d0006', '#79740e', '#b57614', '#076678', '#8f3f71', '#427b58', '#3c3836'],
  ),
  palette(
    'catppuccin-mocha',
    'Catppuccin Mocha',
    true,
    { background: '#1e1e2e', foreground: '#cdd6f4', cursor: '#f5e0dc', selection: '#45475a' },
    ['#45475a', '#f38ba8', '#a6e3a1', '#f9e2af', '#89b4fa', '#f5c2e7', '#94e2d5', '#bac2de'],
    ['#585b70', '#f38ba8', '#a6e3a1', '#f9e2af', '#89b4fa', '#f5c2e7', '#94e2d5', '#a6adc8'],
  ),
  palette(
    'catppuccin-latte',
    'Catppuccin Latte',
    false,
    { background: '#eff1f5', foreground: '#4c4f69', cursor: '#dc8a78', selection: '#ccd0da' },
    ['#5c5f77', '#d20f39', '#40a02b', '#df8e1d', '#1e66f5', '#ea76cb', '#179299', '#acb0be'],
    ['#6c6f85', '#d20f39', '#40a02b', '#df8e1d', '#1e66f5', '#ea76cb', '#179299', '#bcc0cc'],
  ),
  palette(
    'tokyo-night',
    'Tokyo Night',
    true,
    { background: '#1a1b26', foreground: '#c0caf5', selection: '#33467c' },
    ['#15161e', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#a9b1d6'],
    ['#414868', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#c0caf5'],
  ),
  palette(
    'tokyo-day',
    'Tokyo Night Day',
    false,
    { background: '#e1e2e7', foreground: '#3760bf', selection: '#b6bfe2' },
    ['#e9e9ed', '#f52a65', '#587539', '#8c6c3e', '#2e7de9', '#9854f1', '#007197', '#6172b0'],
    ['#a1a6c5', '#f52a65', '#587539', '#8c6c3e', '#2e7de9', '#9854f1', '#007197', '#3760bf'],
  ),
  palette(
    'solarized-dark',
    'Solarized Dark',
    true,
    { background: '#002b36', foreground: '#839496', selection: '#073642' },
    ['#073642', '#dc322f', '#859900', '#b58900', '#268bd2', '#d33682', '#2aa198', '#eee8d5'],
    ['#002b36', '#cb4b16', '#586e75', '#657b83', '#839496', '#6c71c4', '#93a1a1', '#fdf6e3'],
  ),
  palette(
    'solarized-light',
    'Solarized Light',
    false,
    { background: '#fdf6e3', foreground: '#657b83', selection: '#eee8d5' },
    ['#073642', '#dc322f', '#859900', '#b58900', '#268bd2', '#d33682', '#2aa198', '#eee8d5'],
    ['#002b36', '#cb4b16', '#586e75', '#657b83', '#839496', '#6c71c4', '#93a1a1', '#fdf6e3'],
  ),
  palette(
    'one-dark',
    'One Dark',
    true,
    { background: '#282c34', foreground: '#abb2bf', selection: '#3e4451' },
    ['#282c34', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#abb2bf'],
    ['#5c6370', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#ffffff'],
  ),
  palette(
    'one-light',
    'One Light',
    false,
    { background: '#fafafa', foreground: '#383a42', selection: '#e5e5e6' },
    ['#383a42', '#e45649', '#50a14f', '#c18401', '#0184bc', '#a626a4', '#0997b3', '#fafafa'],
    ['#4f525e', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#ffffff'],
  ),
  palette(
    'rose-pine',
    'Rosé Pine',
    true,
    { background: '#191724', foreground: '#e0def4', selection: '#403d52' },
    ['#26233a', '#eb6f92', '#31748f', '#f6c177', '#9ccfd8', '#c4a7e7', '#ebbcba', '#e0def4'],
    ['#6e6a86', '#eb6f92', '#31748f', '#f6c177', '#9ccfd8', '#c4a7e7', '#ebbcba', '#e0def4'],
  ),
  palette(
    'rose-pine-dawn',
    'Rosé Pine Dawn',
    false,
    { background: '#faf4ed', foreground: '#575279', selection: '#dfdad9' },
    ['#f2e9e1', '#b4637a', '#286983', '#ea9d34', '#56949f', '#907aa9', '#d7827e', '#575279'],
    ['#9893a5', '#b4637a', '#286983', '#ea9d34', '#56949f', '#907aa9', '#d7827e', '#575279'],
  ),
  palette(
    'kanagawa',
    'Kanagawa Wave',
    true,
    { background: '#1f1f28', foreground: '#dcd7ba', selection: '#2d4f67' },
    ['#16161d', '#c34043', '#76946a', '#c0a36e', '#7e9cd8', '#957fb8', '#6a9589', '#c8c093'],
    ['#727169', '#e82424', '#98bb6c', '#e6c384', '#7fb4ca', '#938aa9', '#7aa89f', '#dcd7ba'],
  ),
  palette(
    'everforest-dark',
    'Everforest Dark',
    true,
    { background: '#2d353b', foreground: '#d3c6aa', selection: '#475258' },
    ['#475258', '#e67e80', '#a7c080', '#dbbc7f', '#7fbbb3', '#d699b6', '#83c092', '#d3c6aa'],
    ['#475258', '#e67e80', '#a7c080', '#dbbc7f', '#7fbbb3', '#d699b6', '#83c092', '#d3c6aa'],
  ),
  palette(
    'everforest-light',
    'Everforest Light',
    false,
    { background: '#fdf6e3', foreground: '#5c6a72', selection: '#e6e2cc' },
    ['#5c6a72', '#f85552', '#8da101', '#dfa000', '#3a94c5', '#df69ba', '#35a77c', '#dfddc8'],
    ['#5c6a72', '#f85552', '#8da101', '#dfa000', '#3a94c5', '#df69ba', '#35a77c', '#dfddc8'],
  ),
  palette(
    'material',
    'Material Dark',
    true,
    { background: '#212121', foreground: '#eeffff', selection: '#404040' },
    ['#212121', '#f07178', '#c3e88d', '#ffcb6b', '#82aaff', '#c792ea', '#89ddff', '#eeffff'],
    ['#545454', '#f07178', '#c3e88d', '#ffcb6b', '#82aaff', '#c792ea', '#89ddff', '#ffffff'],
  ),
  palette(
    'ayu-dark',
    'Ayu Dark',
    true,
    { background: '#0b0e14', foreground: '#bfbdb6', cursor: '#e6b450', selection: '#273747' },
    ['#1e232b', '#ea6c73', '#7fd962', '#f9af4f', '#53bdfa', '#cda1fa', '#90e1c6', '#c7c7c7'],
    ['#686868', '#f07178', '#aad94c', '#ffb454', '#59c2ff', '#d2a6ff', '#95e6cb', '#ffffff'],
  ),
  palette(
    'ayu-light',
    'Ayu Light',
    false,
    { background: '#fcfcfc', foreground: '#5c6166', cursor: '#ffaa33', selection: '#d1e4f4' },
    ['#000000', '#ea6c6d', '#6cbf43', '#eca944', '#3199e1', '#9e75c7', '#46ba94', '#bababa'],
    ['#686868', '#f07171', '#86b300', '#f2ae49', '#399ee6', '#a37acc', '#4cbf99', '#d1d1d1'],
  ),
];

export const DEFAULT_DARK_THEME = 'midnight';
export const DEFAULT_LIGHT_THEME = 'daylight';

export function findTheme(
  id: string | null | undefined,
  appScheme: 'dark' | 'light',
): TerminalTheme {
  const fallback = appScheme === 'light' ? DEFAULT_LIGHT_THEME : DEFAULT_DARK_THEME;
  const found =
    TERMINAL_THEMES.find((t) => t.id === id) ?? TERMINAL_THEMES.find((t) => t.id === fallback);
  if (found) return found;
  const [first] = TERMINAL_THEMES;
  if (!first) throw new Error('no terminal themes');
  return first;
}

export const TERMINAL_FONTS = [
  'JetBrains Mono',
  'Fira Code',
  'Cascadia Code',
  'Source Code Pro',
  'Hack',
  'Iosevka',
  'SF Mono',
  'Menlo',
  'Consolas',
  'DejaVu Sans Mono',
  'Ubuntu Mono',
] as const;

/** Whether a colour is fully transparent (`#rrggbb00`). */
function isClear(c: string): boolean {
  return c.length === 9 && c.endsWith('00');
}

interface Look {
  colors: TerminalTheme['colors'];
  /** CSS behind the terminal text. */
  backdrop: string;
  minimumContrast: number;
}

/**
 * The terminal's colour scheme in the app theme `app`. `id` is a colour scheme chosen in the
 * terminal settings, a host or a profile; without one (or when it is the theme's own) the
 * theme's palette is used, with the theme's backdrop. A chosen scheme is drawn on its own
 * background. Either keeps the theme's minimum contrast.
 */
function look(id: string | null | undefined, app: ThemeDef): Look {
  const own = !id || (typeof app.terminal.palette === 'string' && id === app.terminal.palette);
  const pal: string | TerminalPalette = own ? app.terminal.palette : id;
  const colors = paletteColors(pal, app);
  if (own && app.terminal.cursor) {
    colors.cursor = app.terminal.cursor;
    colors.selectionBackground = `${app.terminal.cursor.slice(0, 7)}${app.scheme === 'light' ? '30' : '45'}`;
  }
  const mode: TerminalBackdrop = own ? app.terminal.backdrop : 'solid';
  const pulse = pal === PULSE_THEME;
  // Pulse has no background of its own in dark mode: it sits on the app's.
  const ownBg = colors.background && !isClear(colors.background) ? colors.background : null;
  let backdrop: string;
  if (mode === 'solid') {
    const bg = ownBg ?? mix(app.colors.bg, '#000000', 0.18);
    colors.background = bg;
    backdrop = bg;
  } else {
    const tint = pulse || !ownBg ? app.colors.bg.slice(0, 7) : ownBg.slice(0, 7);
    // See-through, in about the colour that shows: xterm measures text contrast against it
    // (black would have it lighten text on a light backdrop), and blends dim text into it.
    const behind =
      mode === 'transparent'
        ? app.colors.bg.slice(0, 7)
        : mix(app.colors.bg.slice(0, 7), mix(tint, '#000000', 0.18), app.terminal.opacity);
    colors.background = `${behind.slice(0, 7)}00`;
    backdrop =
      mode === 'transparent'
        ? 'transparent'
        : `color-mix(in oklab, color-mix(in oklab, ${pulse || !ownBg ? 'var(--bg)' : ownBg} 82%, black) ${String(Math.round(app.terminal.opacity * 100))}%, transparent)`;
  }
  return {
    colors: withScrollbar(colors),
    backdrop,
    // Pulse's light variant is too pale to draw as it is (its bright yellow, say).
    minimumContrast:
      pulse && !own
        ? Math.max(DEFAULT_MINIMUM_CONTRAST, app.terminal.minimumContrast)
        : app.terminal.minimumContrast,
  };
}

/** Colours for xterm (see `look`). */
export function themeColors(id: string | null | undefined, app: ThemeDef): TerminalTheme['colors'] {
  return look(id, app).colors;
}

/**
 * The scrollbar in the theme's text colour. xterm's defaults are white: a white slider is
 * invisible on a light background, and the overview ruler next to it (failed commands, search
 * matches) draws a white line along its left edge in every theme.
 */
export function withScrollbar(colors: TerminalTheme['colors']): TerminalTheme['colors'] {
  const fg = /^#[0-9a-f]{6}/i.exec(colors.foreground ?? '')?.[0] ?? '#888888';
  return {
    ...colors,
    scrollbarSliderBackground: `${fg}33`,
    scrollbarSliderHoverBackground: `${fg}59`,
    scrollbarSliderActiveBackground: `${fg}73`,
    overviewRulerBorder: '#00000000',
  };
}

/** xterm colours of a custom palette. */
export function customColors(p: TerminalPalette): TerminalTheme['colors'] {
  return palette('custom', 'Custom', true, p, p.ansi as Eight, p.bright as Eight).colors;
}

/** A palette (to edit) from xterm colours. */
export function paletteOf(c: TerminalTheme['colors']): TerminalPalette {
  const pick = (v: string | undefined, fallback: string) =>
    v && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(v) ? v.toLowerCase() : fallback;
  const fg = pick(c.foreground, '#e4e2ee');
  return {
    background: pick(c.background, '#00000000'),
    foreground: fg,
    cursor: pick(c.cursor, fg),
    selection: pick(c.selectionBackground, '#ffffff30'),
    ansi: [c.black, c.red, c.green, c.yellow, c.blue, c.magenta, c.cyan, c.white].map((v) =>
      pick(v, fg),
    ),
    bright: [
      c.brightBlack,
      c.brightRed,
      c.brightGreen,
      c.brightYellow,
      c.brightBlue,
      c.brightMagenta,
      c.brightCyan,
      c.brightWhite,
    ].map((v) => pick(v, fg)),
  };
}

/**
 * The colours of palette `pal`. "Pulse" takes the light/dark mode and accent of the app theme;
 * the old defaults "Midnight" and "Daylight" take its accent for the cursor and selection, and
 * Midnight its background. Other schemes are used as they are.
 */
function paletteColors(pal: string | TerminalPalette, app: ThemeDef): TerminalTheme['colors'] {
  if (typeof pal !== 'string') return customColors(pal);
  const theme = findTheme(pal, app.scheme);
  const accent = app.colors.accent.slice(0, 7);
  const bg = app.colors.bg.slice(0, 7);
  if (theme.id === PULSE_THEME) {
    const light = app.scheme === 'light';
    const base = light ? findTheme(DEFAULT_LIGHT_THEME, 'light').colors : theme.colors;
    return {
      ...base,
      // Light mode stays solid so xterm can raise text contrast against it (see minimumContrast).
      background: light ? '#f7f7fa' : '#00000000',
      cursor: accent,
      cursorAccent: light ? '#ffffff' : bg,
      selectionBackground: `${accent}${light ? '30' : '45'}`,
    };
  }
  if (theme.id !== DEFAULT_DARK_THEME && theme.id !== DEFAULT_LIGHT_THEME) {
    return { ...theme.colors };
  }
  return {
    ...theme.colors,
    ...(theme.dark ? { background: bg } : {}),
    cursor: accent,
    cursorAccent: theme.dark ? bg : '#ffffff',
    selectionBackground: `${accent}${theme.dark ? '40' : '30'}`,
  };
}

/** What sits behind the terminal text (CSS): see `look`. */
export function terminalBackdrop(id: string | null | undefined, app: ThemeDef): string {
  return look(id, app).backdrop;
}

/** Background for a theme's preview tile (Pulse shows the glow it sits on). */
export function themePreviewBackground(theme: TerminalTheme): string {
  if (theme.id !== PULSE_THEME) return theme.colors.background ?? '#000';
  return 'radial-gradient(90% 120% at 10% 0%, rgb(var(--glow-1) / 0.45), transparent 70%), radial-gradient(80% 100% at 100% 100%, rgb(var(--glow-2) / 0.35), transparent 70%), #0d0c12';
}

/**
 * Minimum contrast ratio xterm enforces for text against the background (cards keep it too, see
 * `contrast.ts`). The theme sets it, for its own palette and any scheme chosen over it: 4.5:1
 * (WCAG AA) unless it says otherwise, as many schemes have colours too faint for their own
 * background (One Light's bright ones, Solarized's greys). 1 draws a scheme's colours exactly.
 */
export function minimumContrast(id: string | null | undefined, app: ThemeDef): number {
  return look(id, app).minimumContrast;
}

/**
 * The colours text drawn outside xterm (cards, the jobs bar, prompt chips, previews) is resolved
 * against: the scheme's, at the terminal's minimum contrast.
 */
export function colourScheme(id: string | null | undefined, app: ThemeDef): ColourScheme {
  const l = look(id, app);
  const opaque = (c: string | undefined) => /^#[0-9a-f]{6}/i.exec(c ?? '')?.[0]?.toLowerCase();
  const behind = opaque(l.colors.background) ?? opaque(app.colors.bg) ?? '#000000';
  return {
    palette: fullPalette(l.colors),
    foreground: opaque(l.colors.foreground) ?? 'var(--text)',
    // A see-through background holds about the colour that shows through it: inverse text
    // uses that.
    background: behind,
    minimumContrast: l.minimumContrast,
    behind,
  };
}
