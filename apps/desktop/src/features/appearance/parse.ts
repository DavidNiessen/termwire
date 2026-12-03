// SPDX-License-Identifier: GPL-3.0-or-later
/** Validation of themes with the built-in defaults (see validate.ts). */
import { defaultTheme } from './builtins';
import type { TerminalPalette, ThemeDef } from './model';
import { normalizeTheme } from './validate';

/** A fallback palette for custom terminal palettes with missing colours. */
const FALLBACK_PALETTE: TerminalPalette = {
  background: '#0d1017',
  foreground: '#d8dcea',
  cursor: '#d8dcea',
  selection: '#2a3150',
  ansi: ['#1a1e2b', '#f2687a', '#5fd69b', '#f4c15c', '#6f9cff', '#b58bff', '#4fd0e0', '#c9cee0'],
  bright: ['#4a5270', '#ff8a98', '#84e6b4', '#ffd685', '#93b6ff', '#cbaaff', '#7be2ee', '#f4f6fb'],
};

/** Validates a theme (from a file, the clipboard or the vault). Throws a ThemeError. */
export function parseTheme(value: unknown): ThemeDef {
  return normalizeTheme(value, defaultTheme, FALLBACK_PALETTE);
}
