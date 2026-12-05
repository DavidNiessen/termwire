// SPDX-License-Identifier: GPL-3.0-or-later
/** Validation of themes with the built-in defaults (see validate.ts). */
import { defaultTheme } from './builtins';
import type { TerminalPalette, ThemeDef } from './model';
import { normalizeTheme } from './validate';

/** A fallback palette for custom terminal palettes with missing colours (Midnight's). */
const FALLBACK_PALETTE: TerminalPalette = {
  background: '#0d1017',
  foreground: '#d8dcea',
  cursor: '#d8dcea',
  selection: '#2a3150',
  ansi: ['#1a1e2b', '#f75b6b', '#31d78c', '#fbbb2d', '#5a8cfc', '#aa6ef3', '#1ecbdd', '#c9cee0'],
  bright: ['#4a5270', '#fd7881', '#4eeb9f', '#fecc6d', '#7ca5fc', '#be90fc', '#42e2f5', '#f4f6fb'],
};

/** Validates a theme (from a file, the clipboard or the vault). Throws a ThemeError. */
export function parseTheme(value: unknown): ThemeDef {
  return normalizeTheme(value, defaultTheme, FALLBACK_PALETTE);
}
