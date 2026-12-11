// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The themes that come with Termwire. "Basalt" (dark, with Basalt Light) is the app's own design
 * and the default: flat, dense panes on a darker window frame. "Pulse" (with its colour variants
 * Iris, Glacier, Ember, Rose, Moss and Mono) is the glass design: glass panels over a slowly
 * moving glow. The flat themes take their colours from the terminal colour schemes of the same
 * name (features/terminal/themes.ts); the others are originals of this project.
 */
import { DEFAULT_MINIMUM_CONTRAST } from '@/features/terminal/contrast';

import {
  BUNDLED_FONTS,
  type AnimatedBackground,
  THEME_SCHEMA,
  type Background,
  type Scheme,
  type ThemeColors,
  type ThemeDef,
  type ThemeEditor,
  type ThemeTerminal,
  defaultEditor,
} from './model';

export const DEFAULT_DARK = 'basalt';
export const DEFAULT_LIGHT = 'basalt-light';

/**
 * Basalt: cool charcoal panes (`panel`) on a near-black window frame (`bg`), a soft violet
 * accent, and the terminal drawn in the panes' own colour so a pane reads as one surface.
 */
const BASALT_DARK: ThemeColors = {
  bg: '#0c0e12',
  panel: '#15171c',
  text: '#e6e8eb',
  textMuted: '#a3a8b1',
  textSubtle: '#858a94',
  primary: '#f2f3f5',
  primaryHover: '#dadde1',
  primaryFg: '#0c0e12',
  accent: '#a594ff',
  accentHover: '#b8aaff',
  accentFg: '#0e0b1e',
  accentText: '#b3a5ff',
  success: '#6fd08c',
  warning: '#f0c35e',
  danger: '#f2777a',
  info: '#7cb3ff',
  glow: ['#2a2f3a', '#1b1e25'],
};

const BASALT_LIGHT: ThemeColors = {
  bg: '#e6e7eb',
  panel: '#fbfbfc',
  text: '#16181d',
  textMuted: '#4d525c',
  textSubtle: '#636873',
  primary: '#16181d',
  primaryHover: '#2b2e35',
  primaryFg: '#ffffff',
  accent: '#5b47e0',
  accentHover: '#4b37cf',
  accentFg: '#ffffff',
  accentText: '#4a37c9',
  success: '#15803d',
  warning: '#b45309',
  danger: '#dc2626',
  info: '#1d4ed8',
  glow: ['#c9ccd4', '#dcdee3'],
};

/** Basalt (or Basalt Light): the default theme, and what other themes' missing values come from. */
function basalt(scheme: Scheme): ThemeDef {
  const dark = scheme === 'dark';
  return {
    schema: THEME_SCHEMA,
    id: dark ? 'basalt' : 'basalt-light',
    name: dark ? 'Basalt' : 'Basalt Light',
    description: dark
      ? 'Charcoal panes on a near-black frame, with a soft violet accent.'
      : 'White panes on a cool grey frame, with a violet accent.',
    author: 'Termwire',
    scheme,
    pair: dark ? 'basalt-light' : 'basalt',
    colors: { ...(dark ? BASALT_DARK : BASALT_LIGHT) },
    surfaces: { style: 'solid', translucency: 1, blur: 22, borders: 1, shadows: true },
    background: { kind: 'solid' },
    overlay: { vignette: 0, grain: 0, readable: true },
    fonts: { ui: BUNDLED_FONTS.ui, display: BUNDLED_FONTS.display, mono: BUNDLED_FONTS.mono },
    terminal: {
      palette: dark ? 'basalt' : 'basalt-light',
      backdrop: 'solid',
      opacity: 0.5,
      cursor: null,
      minimumContrast: DEFAULT_MINIMUM_CONTRAST,
    },
    editor: defaultEditor(),
  };
}

/** The default theme of a scheme (what missing values of other themes are taken from). */
export function defaultTheme(scheme: Scheme): ThemeDef {
  return basalt(scheme);
}

const DARK_COLORS: ThemeColors = {
  bg: '#0d0c12',
  panel: '#0d0c12',
  text: '#f5f7fa',
  textMuted: '#aeb5bf',
  textSubtle: '#8a929d',
  primary: '#ffffff',
  primaryHover: '#e9edf1',
  primaryFg: '#0b0f12',
  accent: '#b3a6ff',
  accentHover: '#c6bcff',
  accentFg: '#0f0b1f',
  accentText: '#b3a6ff',
  success: '#4ade80',
  warning: '#fbbf24',
  danger: '#f87171',
  info: '#8ec5ff',
  glow: ['#826eff', '#5a8ce6'],
};

const LIGHT_COLORS: ThemeColors = {
  bg: '#eef0f5',
  panel: '#ffffff',
  text: '#0b0f12',
  textMuted: '#4a5260',
  textSubtle: '#5f6774',
  primary: '#0b0f12',
  primaryHover: '#262c33',
  primaryFg: '#ffffff',
  accent: '#5b47e0',
  accentHover: '#4b37cf',
  accentFg: '#ffffff',
  accentText: '#4a37c9',
  success: '#15803d',
  warning: '#b45309',
  danger: '#dc2626',
  info: '#1d4ed8',
  glow: ['#826eff', '#5a8ce6'],
};

const GLOW: AnimatedBackground = {
  kind: 'animated',
  effect: 'glow',
  colors: ['#826eff', '#5a8ce6'],
  speed: 1,
  intensity: 1,
  scale: 1,
  density: 0.5,
};

/** Pulse's own type: Manrope, with the wide Archivo for titles. */
const PULSE_FONTS: ThemeDef['fonts'] = {
  ui: BUNDLED_FONTS.manrope,
  display: BUNDLED_FONTS.archivo,
  mono: BUNDLED_FONTS.mono,
};

const PULSE_TERMINAL: ThemeTerminal = {
  palette: 'pulse',
  backdrop: 'tinted',
  opacity: 0.5,
  cursor: null,
  minimumContrast: DEFAULT_MINIMUM_CONTRAST,
};

/**
 * Pulse · Iris: the glass design, and the base of the Pulse variants and of the themes with a
 * picture behind the window (an effect or a gradient).
 */
function base(scheme: Scheme): ThemeDef {
  const dark = scheme === 'dark';
  return {
    schema: THEME_SCHEMA,
    id: dark ? 'pulse-iris' : 'pulse-iris-light',
    name: dark ? 'Pulse · Iris' : 'Pulse · Iris Light',
    author: 'Termwire',
    scheme,
    pair: dark ? 'pulse-iris-light' : 'pulse-iris',
    colors: { ...(dark ? DARK_COLORS : LIGHT_COLORS), glow: ['#826eff', '#5a8ce6'] },
    surfaces: { style: 'glass', translucency: 1, blur: 22, borders: 1, shadows: true },
    background: { ...GLOW, colors: ['#826eff', '#5a8ce6'] },
    overlay: { vignette: 0, grain: 0, readable: true },
    fonts: { ...PULSE_FONTS },
    terminal: dark ? { ...PULSE_TERMINAL } : { ...PULSE_TERMINAL, backdrop: 'solid' },
    editor: defaultEditor(),
  };
}

interface Spec {
  id: string;
  name: string;
  scheme: Scheme;
  pair?: string;
  description?: string;
  colors: Partial<ThemeColors>;
  surfaces?: Partial<ThemeDef['surfaces']>;
  background?: Background;
  overlay?: Partial<ThemeDef['overlay']>;
  fonts?: Partial<ThemeDef['fonts']>;
  terminal?: Partial<ThemeTerminal>;
  editor?: ThemeEditor;
}

function make(s: Spec): ThemeDef {
  const b = base(s.scheme);
  const colors = { ...b.colors, ...s.colors };
  if (!s.colors.panel) colors.panel = s.scheme === 'dark' ? colors.bg : b.colors.panel;
  return {
    ...b,
    id: s.id,
    name: s.name,
    ...(s.description ? { description: s.description } : {}),
    pair: s.pair,
    colors,
    surfaces: { ...b.surfaces, ...s.surfaces },
    background: s.background ?? {
      ...GLOW,
      colors: [...colors.glow],
    },
    overlay: { ...b.overlay, ...s.overlay },
    fonts: { ...b.fonts, ...s.fonts },
    terminal: { ...b.terminal, ...s.terminal },
    editor: s.editor ?? b.editor,
  };
}

/**
 * Flat: opaque panels on a plain colour, no motion, the terminal in its own colours (kept at
 * the minimum contrast of every theme).
 */
function flat(s: Spec & { palette: string | ThemeTerminal['palette'] }): ThemeDef {
  return make({
    ...s,
    surfaces: { style: 'solid', shadows: s.scheme === 'light', ...s.surfaces },
    background: { kind: 'solid' },
    terminal: { palette: s.palette, backdrop: 'solid', ...s.terminal },
  });
}

function animated(
  effect: AnimatedBackground['effect'],
  colors: string[],
  rest: Partial<Omit<AnimatedBackground, 'kind' | 'effect' | 'colors'>> = {},
): AnimatedBackground {
  return {
    kind: 'animated',
    effect,
    colors,
    speed: 1,
    intensity: 1,
    scale: 1,
    density: 0.5,
    ...rest,
  };
}

/** Pulse colour variants: [id, name, dark accent set, light accent set, glow, dark bg]. */
const PULSE: [
  string,
  string,
  [string, string, string, string],
  [string, string, string],
  [string, string],
  string,
][] = [
  [
    'iris',
    'Iris',
    ['#b3a6ff', '#c6bcff', '#0f0b1f', '#b3a6ff'],
    ['#5b47e0', '#4b37cf', '#4a37c9'],
    ['#826eff', '#5a8ce6'],
    '#0d0c12',
  ],
  [
    'glacier',
    'Glacier',
    ['#6fe3d9', '#93ece4', '#041312', '#6fe3d9'],
    ['#0b7d74', '#096a62', '#0b6b63'],
    ['#46bec8', '#5078dc'],
    '#0b0f12',
  ],
  [
    'ember',
    'Ember',
    ['#ff8a4c', '#ffa06c', '#140b06', '#ff9a63'],
    ['#c2410c', '#a8380a', '#9a3412'],
    ['#ff783c', '#be465a'],
    '#100d0c',
  ],
  [
    'rose',
    'Rose',
    ['#ff8fbd', '#ffa8cc', '#1f0812', '#ff9ac4'],
    ['#be185d', '#a3144f', '#9d174d'],
    ['#ff64a0', '#9650c8'],
    '#110c0f',
  ],
  [
    'moss',
    'Moss',
    ['#93d99a', '#ade3b2', '#07160a', '#9ddfa3'],
    ['#2f7d3a', '#276a31', '#276a31'],
    ['#6ec878', '#3c968c'],
    '#0c100d',
  ],
  [
    'mono',
    'Mono',
    ['#e8e8ec', '#ffffff', '#0e0e10', '#e8e8ec'],
    ['#18181b', '#2c2c30', '#18181b'],
    ['#a0a0af', '#6e6e82'],
    '#0e0e10',
  ],
];

function pulseThemes(): ThemeDef[] {
  return PULSE.flatMap(([key, label, d, l, glow, bg]) => {
    const id = `pulse-${key}`;
    const background: Background = { ...GLOW, colors: [...glow] };
    return [
      make({
        id,
        name: `Pulse · ${label}`,
        scheme: 'dark',
        pair: `${id}-light`,
        description: 'Glass panels over a slowly moving glow.',
        colors: {
          bg,
          panel: bg,
          accent: d[0],
          accentHover: d[1],
          accentFg: d[2],
          accentText: d[3],
          glow,
        },
        background,
      }),
      make({
        id: `${id}-light`,
        name: `Pulse · ${label} Light`,
        scheme: 'light',
        pair: id,
        description: 'Glass panels over a slowly moving glow.',
        colors: { accent: l[0], accentHover: l[1], accentFg: '#ffffff', accentText: l[2], glow },
        background,
      }),
    ];
  });
}

const FLAT: ThemeDef[] = [
  flat({
    id: 'graphite',
    name: 'Graphite',
    scheme: 'dark',
    pair: 'paper',
    description: 'Flat and quiet: plain grey panels, no glass, no motion.',
    colors: {
      bg: '#1f1f1f',
      panel: '#181818',
      text: '#e6e6e6',
      textMuted: '#ababab',
      textSubtle: '#8f8f8f',
      primary: '#f0f0f0',
      primaryHover: '#d9d9d9',
      primaryFg: '#181818',
      accent: '#4fa3f7',
      accentHover: '#6fb4f9',
      accentFg: '#04121f',
      accentText: '#6fb4f9',
      glow: ['#3c3c3c', '#2a2a2a'],
    },
    palette: {
      background: '#1f1f1f',
      foreground: '#cccccc',
      cursor: '#e6e6e6',
      selection: '#264f78',
      ansi: [
        '#000000',
        '#cd3131',
        '#0dbc79',
        '#e5e510',
        '#2472c8',
        '#bc3fbc',
        '#11a8cd',
        '#e5e5e5',
      ],
      bright: [
        '#666666',
        '#f14c4c',
        '#23d18b',
        '#f5f543',
        '#3b8eea',
        '#d670d6',
        '#29b8db',
        '#e5e5e5',
      ],
    },
  }),
  flat({
    id: 'paper',
    name: 'Paper',
    scheme: 'light',
    pair: 'graphite',
    description: 'Flat and bright: white panels on warm grey.',
    colors: {
      bg: '#f3f3f2',
      panel: '#ffffff',
      text: '#1c1c1c',
      textMuted: '#4f4f4f',
      textSubtle: '#636363',
      primary: '#1c1c1c',
      primaryHover: '#333333',
      primaryFg: '#ffffff',
      accent: '#2563eb',
      accentHover: '#1d4ed8',
      accentFg: '#ffffff',
      accentText: '#1d4ed8',
      glow: ['#d4d4d4', '#e5e5e5'],
    },
    palette: 'one-light',
  }),
  flat({
    id: 'slate',
    name: 'Slate',
    scheme: 'dark',
    description: 'Flat blue-grey with a sky accent.',
    colors: {
      bg: '#0f172a',
      panel: '#0b1222',
      text: '#e2e8f0',
      textMuted: '#a3b1c6',
      textSubtle: '#8391a7',
      primary: '#f1f5f9',
      primaryHover: '#dbe3ec',
      primaryFg: '#0f172a',
      accent: '#38bdf8',
      accentHover: '#60cbfa',
      accentFg: '#04131c',
      accentText: '#38bdf8',
      glow: ['#1e3a5f', '#0f2a44'],
    },
    palette: 'midnight',
  }),
  flat({
    id: 'nord',
    name: 'Nord',
    scheme: 'dark',
    description: 'Arctic blue-greys, after the Nord palette.',
    colors: {
      bg: '#2e3440',
      panel: '#292e39',
      text: '#eceff4',
      textMuted: '#d8dee9',
      textSubtle: '#aeb7c6',
      primary: '#eceff4',
      primaryHover: '#d8dee9',
      primaryFg: '#2e3440',
      accent: '#88c0d0',
      accentHover: '#9fcdda',
      accentFg: '#2e3440',
      accentText: '#88c0d0',
      success: '#a3be8c',
      warning: '#ebcb8b',
      danger: '#d08770',
      info: '#81a1c1',
      glow: ['#5e81ac', '#88c0d0'],
    },
    palette: 'nord',
  }),
  flat({
    id: 'dracula',
    name: 'Dracula',
    scheme: 'dark',
    description: 'Purple and pink on deep grey, after the Dracula palette.',
    colors: {
      bg: '#282a36',
      panel: '#21222c',
      text: '#f8f8f2',
      textMuted: '#c9cbd9',
      textSubtle: '#a7abc6',
      primary: '#f8f8f2',
      primaryHover: '#e2e2dc',
      primaryFg: '#282a36',
      accent: '#bd93f9',
      accentHover: '#cba8fa',
      accentFg: '#1e1f29',
      accentText: '#bd93f9',
      success: '#50fa7b',
      warning: '#f1fa8c',
      danger: '#ff5555',
      info: '#8be9fd',
      glow: ['#bd93f9', '#ff79c6'],
    },
    palette: 'dracula',
  }),
  flat({
    id: 'tokyo-night',
    name: 'Tokyo Night',
    scheme: 'dark',
    pair: 'tokyo-day',
    description: 'Neon blues on midnight, after Tokyo Night.',
    colors: {
      bg: '#1a1b26',
      panel: '#16161e',
      text: '#c0caf5',
      textMuted: '#a9b1d6',
      textSubtle: '#8089b3',
      primary: '#c0caf5',
      primaryHover: '#a9b5ee',
      primaryFg: '#1a1b26',
      accent: '#7aa2f7',
      accentHover: '#93b4f9',
      accentFg: '#11121a',
      accentText: '#7aa2f7',
      success: '#9ece6a',
      warning: '#e0af68',
      danger: '#f7768e',
      info: '#7dcfff',
      glow: ['#7aa2f7', '#bb9af7'],
    },
    palette: 'tokyo-night',
  }),
  flat({
    id: 'tokyo-day',
    name: 'Tokyo Night Day',
    scheme: 'light',
    pair: 'tokyo-night',
    description: 'The light variant of Tokyo Night.',
    colors: {
      bg: '#e1e2e7',
      panel: '#ececf0',
      text: '#2b3260',
      textMuted: '#454c78',
      textSubtle: '#575d85',
      primary: '#2b3260',
      primaryHover: '#3b4377',
      primaryFg: '#ffffff',
      accent: '#2e5fd0',
      accentHover: '#2752b8',
      accentFg: '#ffffff',
      accentText: '#2a56bd',
      success: '#3f6b26',
      warning: '#8c5a1e',
      danger: '#c4204f',
      info: '#00668a',
      glow: ['#2e7de9', '#9854f1'],
    },
    palette: 'tokyo-day',
  }),
  flat({
    id: 'catppuccin-mocha',
    name: 'Catppuccin Mocha',
    scheme: 'dark',
    pair: 'catppuccin-latte',
    description: 'Soothing pastels, after Catppuccin Mocha.',
    colors: {
      bg: '#1e1e2e',
      panel: '#181825',
      text: '#cdd6f4',
      textMuted: '#bac2de',
      textSubtle: '#9399b2',
      primary: '#cdd6f4',
      primaryHover: '#b4befe',
      primaryFg: '#1e1e2e',
      accent: '#cba6f7',
      accentHover: '#d8bcf9',
      accentFg: '#1e1e2e',
      accentText: '#cba6f7',
      success: '#a6e3a1',
      warning: '#f9e2af',
      danger: '#f38ba8',
      info: '#89b4fa',
      glow: ['#cba6f7', '#89b4fa'],
    },
    palette: 'catppuccin-mocha',
  }),
  flat({
    id: 'catppuccin-latte',
    name: 'Catppuccin Latte',
    scheme: 'light',
    pair: 'catppuccin-mocha',
    description: 'Soothing pastels, after Catppuccin Latte.',
    colors: {
      bg: '#eff1f5',
      panel: '#e6e9ef',
      text: '#3a3d54',
      textMuted: '#4f526b',
      textSubtle: '#5c5f77',
      primary: '#4c4f69',
      primaryHover: '#5c5f77',
      primaryFg: '#ffffff',
      accent: '#7c2fe0',
      accentHover: '#6a22c9',
      accentFg: '#ffffff',
      accentText: '#7329d6',
      success: '#2f7a1f',
      warning: '#a35f0a',
      danger: '#c50e36',
      info: '#1a57d6',
      glow: ['#8839ef', '#1e66f5'],
    },
    palette: 'catppuccin-latte',
  }),
  flat({
    id: 'gruvbox-dark',
    name: 'Gruvbox Dark',
    scheme: 'dark',
    pair: 'gruvbox-light',
    description: 'Retro warm tones, after Gruvbox.',
    colors: {
      bg: '#282828',
      panel: '#1d2021',
      text: '#ebdbb2',
      textMuted: '#d5c4a1',
      textSubtle: '#a89984',
      primary: '#ebdbb2',
      primaryHover: '#d5c4a1',
      primaryFg: '#282828',
      accent: '#fabd2f',
      accentHover: '#fbc951',
      accentFg: '#282828',
      accentText: '#fabd2f',
      success: '#b8bb26',
      warning: '#fe8019',
      danger: '#fb4934',
      info: '#83a598',
      glow: ['#fe8019', '#fabd2f'],
    },
    palette: 'gruvbox-dark',
  }),
  flat({
    id: 'gruvbox-light',
    name: 'Gruvbox Light',
    scheme: 'light',
    pair: 'gruvbox-dark',
    description: 'Retro warm tones on cream, after Gruvbox.',
    colors: {
      bg: '#fbf1c7',
      panel: '#f2e5bc',
      text: '#3c3836',
      textMuted: '#504945',
      textSubtle: '#665c54',
      primary: '#3c3836',
      primaryHover: '#504945',
      primaryFg: '#fbf1c7',
      accent: '#af3a03',
      accentHover: '#9a3302',
      accentFg: '#ffffff',
      accentText: '#9d3402',
      success: '#79740e',
      warning: '#9a5a0e',
      danger: '#9d0006',
      info: '#076678',
      glow: ['#d65d0e', '#d79921'],
    },
    palette: 'gruvbox-light',
  }),
  flat({
    id: 'solarized-dark',
    name: 'Solarized Dark',
    scheme: 'dark',
    pair: 'solarized-light',
    description: 'Precision colours, after Solarized.',
    colors: {
      bg: '#002b36',
      panel: '#00212b',
      text: '#eee8d5',
      textMuted: '#a4b2b2',
      textSubtle: '#8a9b9c',
      primary: '#eee8d5',
      primaryHover: '#ddd6c1',
      primaryFg: '#002b36',
      accent: '#2aa198',
      accentHover: '#36b5ab',
      accentFg: '#001a20',
      accentText: '#36b5ab',
      success: '#859900',
      warning: '#b58900',
      danger: '#dc322f',
      info: '#268bd2',
      glow: ['#268bd2', '#2aa198'],
    },
    palette: 'solarized-dark',
  }),
  flat({
    id: 'solarized-light',
    name: 'Solarized Light',
    scheme: 'light',
    pair: 'solarized-dark',
    description: 'Precision colours on cream, after Solarized.',
    colors: {
      bg: '#fdf6e3',
      panel: '#eee8d5',
      text: '#073642',
      textMuted: '#40555c',
      textSubtle: '#52666c',
      primary: '#073642',
      primaryHover: '#0d4757',
      primaryFg: '#fdf6e3',
      accent: '#1c6f9e',
      accentHover: '#175d85',
      accentFg: '#ffffff',
      accentText: '#1a6694',
      success: '#5c6b00',
      warning: '#7d5e00',
      danger: '#b8221f',
      info: '#1c6f9e',
      glow: ['#268bd2', '#2aa198'],
    },
    palette: 'solarized-light',
  }),
  flat({
    id: 'everforest',
    name: 'Everforest',
    scheme: 'dark',
    description: 'Soft greens of a forest, after Everforest.',
    colors: {
      bg: '#2d353b',
      panel: '#272e33',
      text: '#d3c6aa',
      textMuted: '#b5b9a7',
      textSubtle: '#9da9a0',
      primary: '#d3c6aa',
      primaryHover: '#c3b694',
      primaryFg: '#2d353b',
      accent: '#a7c080',
      accentHover: '#b6cb95',
      accentFg: '#232a2e',
      accentText: '#a7c080',
      success: '#a7c080',
      warning: '#dbbc7f',
      danger: '#e67e80',
      info: '#7fbbb3',
      glow: ['#a7c080', '#83c092'],
    },
    palette: 'everforest-dark',
  }),
  flat({
    id: 'high-contrast',
    name: 'High Contrast',
    scheme: 'dark',
    pair: 'high-contrast-light',
    description: 'Black and white with strong borders, for the most legibility.',
    // Black panes on a dark grey frame: the frame's gaps draw the panes' edges.
    colors: {
      bg: '#1a1a1a',
      panel: '#000000',
      text: '#ffffff',
      textMuted: '#e6e6e6',
      textSubtle: '#cccccc',
      primary: '#ffffff',
      primaryHover: '#e6e6e6',
      primaryFg: '#000000',
      accent: '#ffd400',
      accentHover: '#ffe14d',
      accentFg: '#000000',
      accentText: '#ffd400',
      success: '#3dff8a',
      warning: '#ffd400',
      danger: '#ff6b6b',
      info: '#6bc8ff',
      glow: ['#ffd400', '#6bc8ff'],
    },
    surfaces: { borders: 2.5 },
    palette: 'midnight',
    terminal: { minimumContrast: 7 },
  }),
  flat({
    id: 'high-contrast-light',
    name: 'High Contrast Light',
    scheme: 'light',
    pair: 'high-contrast',
    description: 'White and black with strong borders, for the most legibility.',
    // White panes on a light grey frame: the frame's gaps draw the panes' edges.
    colors: {
      bg: '#e5e5e5',
      panel: '#ffffff',
      text: '#000000',
      textMuted: '#1f1f1f',
      textSubtle: '#333333',
      primary: '#000000',
      primaryHover: '#1f1f1f',
      primaryFg: '#ffffff',
      accent: '#0040c0',
      accentHover: '#00349c',
      accentFg: '#ffffff',
      accentText: '#0040c0',
      success: '#006b2c',
      warning: '#7a4a00',
      danger: '#b00020',
      info: '#0040c0',
      glow: ['#0040c0', '#000000'],
    },
    surfaces: { borders: 2.5 },
    palette: 'daylight',
    terminal: { minimumContrast: 7 },
  }),
];

const ANIMATED: ThemeDef[] = [
  make({
    id: 'aurora',
    name: 'Aurora',
    scheme: 'dark',
    pair: 'aurora-light',
    description: 'Drifting smoke in violet, cyan and rose.',
    colors: {
      bg: '#07060b',
      accent: '#a99bff',
      accentHover: '#beb3ff',
      accentText: '#a99bff',
      glow: ['#7a66f5', '#54d1f2'],
    },
    background: animated('smoke', ['#7a66f5', '#54d1f2', '#ff7ab8']),
  }),
  make({
    id: 'aurora-light',
    name: 'Aurora Light',
    scheme: 'light',
    pair: 'aurora',
    description: 'Drifting smoke in violet, cyan and rose, on white.',
    colors: { bg: '#f6f5fb', glow: ['#7a66f5', '#54d1f2'] },
    background: animated('smoke', ['#7a66f5', '#54d1f2', '#ff7ab8'], { intensity: 0.8 }),
  }),
  make({
    id: 'ember-smoke',
    name: 'Ember Smoke',
    scheme: 'dark',
    description: 'Warm smoke rising from embers.',
    colors: {
      bg: '#0e0807',
      accent: '#ff8a4c',
      accentHover: '#ffa06c',
      accentFg: '#140b06',
      accentText: '#ff9a63',
      glow: ['#ff5a1f', '#b3261e'],
    },
    background: animated('smoke', ['#ff5a1f', '#b3261e', '#ffb347'], { speed: 0.8 }),
  }),
  make({
    id: 'crimson-pixel',
    name: 'Crimson Pixel',
    scheme: 'dark',
    description: 'Dithered pixel smoke in deep reds.',
    colors: {
      bg: '#110606',
      text: '#f7eeee',
      textMuted: '#c4aeae',
      textSubtle: '#a38989',
      accent: '#ff6a4d',
      accentHover: '#ff8469',
      accentFg: '#1a0604',
      accentText: '#ff7a5e',
      glow: ['#d6452f', '#7a1d1d'],
    },
    background: animated('pixel', ['#1c0707', '#6b1a1a', '#c93a2a'], { speed: 0.7 }),
    overlay: { vignette: 0.45 },
    surfaces: { translucency: 0.8 },
  }),
  make({
    id: 'halftone-noir',
    name: 'Halftone Noir',
    scheme: 'dark',
    description: 'Newsprint dots breathing in grey.',
    colors: {
      bg: '#0a0a0b',
      accent: '#f2f2f2',
      accentHover: '#ffffff',
      accentFg: '#0a0a0b',
      accentText: '#f2f2f2',
      glow: ['#5a5a63', '#2c2c31'],
    },
    background: animated('halftone', ['#26262b', '#8c8c96']),
    overlay: { vignette: 0.35 },
  }),
  make({
    id: 'synthwave',
    name: 'Synthwave',
    scheme: 'dark',
    description: 'A neon grid racing toward the horizon.',
    colors: {
      bg: '#0d0519',
      text: '#fbf3ff',
      textMuted: '#c7b3d9',
      textSubtle: '#a68fbd',
      accent: '#ff4fd8',
      accentHover: '#ff75e1',
      accentFg: '#1a0418',
      accentText: '#ff6fde',
      glow: ['#ff4fd8', '#2de2e6'],
    },
    background: animated('synthgrid', ['#ff4fd8', '#2de2e6', '#7b2dff']),
  }),
  make({
    id: 'deep-space',
    name: 'Deep Space',
    scheme: 'dark',
    description: 'Stars drifting past, far away.',
    colors: {
      bg: '#04050c',
      accent: '#8ab4ff',
      accentHover: '#a6c6ff',
      accentFg: '#040814',
      accentText: '#8ab4ff',
      glow: ['#3b5bdb', '#7048e8'],
    },
    background: animated('starfield', ['#ffffff', '#8ab4ff', '#c39bff'], { speed: 0.6 }),
  }),
  make({
    id: 'digital-rain',
    name: 'Digital Rain',
    scheme: 'dark',
    description: 'Columns of green glyphs falling through the dark.',
    colors: {
      bg: '#020803',
      text: '#e8fff0',
      textMuted: '#9fd4b1',
      textSubtle: '#7fb592',
      accent: '#39ff88',
      accentHover: '#6bffa6',
      accentFg: '#02170a',
      accentText: '#39ff88',
      glow: ['#1f9e55', '#0f5f2c'],
    },
    background: animated('rain', ['#39ff88', '#0f5f2c'], { intensity: 0.7 }),
  }),
  make({
    id: 'constellation',
    name: 'Constellation',
    scheme: 'dark',
    description: 'Points of light that link up as they pass.',
    colors: {
      bg: '#070b14',
      accent: '#6fe3d9',
      accentHover: '#93ece4',
      accentFg: '#041312',
      accentText: '#6fe3d9',
      glow: ['#46bec8', '#5078dc'],
    },
    background: animated('constellation', ['#6fe3d9', '#5078dc']),
  }),
  make({
    id: 'tide',
    name: 'Tide',
    scheme: 'dark',
    description: 'Contour lines shifting like a tide map.',
    colors: {
      bg: '#06121a',
      accent: '#5fd6e3',
      accentHover: '#87e2ec',
      accentFg: '#03161a',
      accentText: '#5fd6e3',
      glow: ['#0f6e8c', '#1b3a5c'],
    },
    background: animated('topo', ['#0f6e8c', '#5fd6e3', '#1b3a5c']),
  }),
  make({
    id: 'plasma',
    name: 'Plasma',
    scheme: 'dark',
    description: 'A slow, liquid mesh of colour.',
    colors: {
      bg: '#0c0714',
      accent: '#ff8fbd',
      accentHover: '#ffa8cc',
      accentFg: '#1f0812',
      accentText: '#ff9ac4',
      glow: ['#ff64a0', '#9650c8'],
    },
    background: animated('plasma', ['#ff64a0', '#9650c8', '#46bec8'], { speed: 0.6 }),
  }),
];

const GRADIENTS: ThemeDef[] = [
  make({
    id: 'dusk',
    name: 'Dusk',
    scheme: 'dark',
    description: 'A still evening sky, violet to wine.',
    colors: {
      bg: '#120c1c',
      accent: '#ffb38a',
      accentHover: '#ffc6a6',
      accentFg: '#1f0d04',
      accentText: '#ffb38a',
      glow: ['#6b3fa0', '#a0304f'],
    },
    background: {
      kind: 'gradient',
      type: 'linear',
      angle: 160,
      stops: [
        { color: '#2b1a4a', at: 0 },
        { color: '#120c1c', at: 55 },
        { color: '#3a1626', at: 100 },
      ],
    },
  }),
  make({
    id: 'lagoon',
    name: 'Lagoon',
    scheme: 'light',
    description: 'Still water and sand, in soft light.',
    colors: {
      bg: '#eaf4f4',
      accent: '#0b7d74',
      accentHover: '#096a62',
      accentFg: '#ffffff',
      accentText: '#0b6b63',
      glow: ['#46bec8', '#e0b98a'],
    },
    background: {
      kind: 'gradient',
      type: 'radial',
      angle: 0,
      stops: [
        { color: '#cdeee9', at: 0 },
        { color: '#eef2fb', at: 60 },
        { color: '#f8efe4', at: 100 },
      ],
    },
  }),
];

/** Every built-in theme, the default (Basalt) first. */
export const BUILTIN_THEMES: readonly ThemeDef[] = [
  basalt('dark'),
  basalt('light'),
  ...pulseThemes(),
  ...FLAT,
  ...ANIMATED,
  ...GRADIENTS,
];

export function isBuiltin(id: string): boolean {
  return BUILTIN_THEMES.some((t) => t.id === id);
}
