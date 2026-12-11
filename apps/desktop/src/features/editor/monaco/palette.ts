// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The editor's colours from the theme (`ThemeDef.editor`): the syntax colours, from the
 * terminal's colour scheme or the app's own colours, with the theme's own colours, bold and
 * italics on top; what is behind the code; and the cursor, selection, line numbers, guides and
 * bracket colours. Pure, so the Monaco theme (theme.ts) and the preview in Appearance → Editor
 * show the same.
 */
import { mix, withAlpha } from '@/features/appearance/color';
import {
  SYNTAX_TOKENS,
  type EditorColor,
  type SyntaxStyle,
  type SyntaxToken,
  type ThemeDef,
} from '@/features/appearance/model';
import { ensureTextContrast } from '@/features/terminal/contrast';
import { minimumContrast, terminalBackdrop, themeColors } from '@/features/terminal/themes';

export interface ResolvedStyle extends SyntaxStyle {
  color: string;
}

export interface EditorPalette {
  foreground: string;
  /** Monaco's background: `#00000000` where the backdrop shows through. */
  background: string;
  /** What is painted behind the editor (CSS). */
  backdrop: string;
  tokens: Record<SyntaxToken, ResolvedStyle>;
  cursor: string;
  selection: string;
  lineHighlight: string;
  lineNumber: string;
  activeLineNumber: string;
  indentGuide: string;
  indentGuideActive: string;
  findMatch: string;
  findMatchHighlight: string;
  bracketMatch: string;
  brackets: string[];
}

const clear = (c: string) => c.length === 9 && c.endsWith('00');
/** An opaque colour (`#rrggbb`, or `#rrggbbff`), which contrast can be measured on. */
const HEX = /^#[0-9a-f]{6}(ff)?$/i;

/** `hex` as given when it has its own alpha (#rrggbbaa), else with alpha `a`. */
function seeThrough(hex: string, a: number): string {
  return hex.length === 9 ? hex : withAlpha(hex, a);
}

/** The syntax colours a base gives, before the theme's own. */
export function baseSyntax(
  theme: ThemeDef,
  terminalTheme: string | null,
): { tokens: Record<SyntaxToken, string>; brackets: string[]; foreground: string } {
  const c = theme.colors;
  if (theme.editor.syntax === 'app') {
    return {
      foreground: c.text,
      tokens: {
        comment: c.textSubtle,
        keyword: c.accentText,
        string: c.success,
        number: c.warning,
        constant: c.warning,
        type: c.info,
        function: c.info,
        variable: c.text,
        parameter: c.text,
        property: c.info,
        tag: c.accentText,
        attribute: c.warning,
        regexp: c.info,
        operator: c.textMuted,
        punctuation: c.textMuted,
        invalid: c.danger,
      },
      brackets: [c.warning, c.accentText, c.info, c.success, c.info, c.danger],
    };
  }
  const t = themeColors(terminalTheme, theme);
  const foreground = t.foreground ?? c.text;
  return {
    foreground,
    tokens: {
      comment: t.brightBlack ?? c.textSubtle,
      keyword: t.magenta ?? c.accentText,
      string: t.green ?? c.success,
      number: t.yellow ?? c.warning,
      constant: t.brightRed ?? c.warning,
      type: t.cyan ?? c.info,
      function: t.blue ?? c.info,
      variable: foreground,
      parameter: foreground,
      property: t.blue ?? c.info,
      tag: t.red ?? c.danger,
      attribute: t.yellow ?? c.warning,
      regexp: t.brightCyan ?? c.info,
      operator: t.cyan ?? c.textMuted,
      punctuation: c.textMuted,
      invalid: t.red ?? c.danger,
    },
    brackets: [
      t.yellow ?? c.warning,
      t.magenta ?? c.accentText,
      t.cyan ?? c.info,
      t.green ?? c.success,
      t.blue ?? c.info,
      t.red ?? c.danger,
    ],
  };
}

/** Behind the code: Monaco's background and the CSS painted behind the editor. */
function surface(
  theme: ThemeDef,
  terminalTheme: string | null,
): { background: string; backdrop: string } {
  const ed = theme.editor;
  const own = ed.colors.background;
  if (ed.backdrop === 'terminal') {
    const bg = themeColors(terminalTheme, theme).background ?? theme.colors.bg;
    return {
      background: clear(bg) ? '#00000000' : bg,
      backdrop: terminalBackdrop(terminalTheme, theme),
    };
  }
  if (ed.backdrop === 'solid') {
    const bg = own ?? mix(theme.colors.bg, '#000000', theme.scheme === 'dark' ? 0.18 : 0.03);
    return { background: bg, backdrop: bg };
  }
  if (ed.backdrop === 'transparent') return { background: '#00000000', backdrop: 'transparent' };
  const tint = own ?? 'color-mix(in oklab, var(--bg) 82%, black)';
  return {
    background: '#00000000',
    backdrop: `color-mix(in oklab, ${tint} ${String(Math.round(ed.opacity * 100))}%, transparent)`,
  };
}

/** Every colour of the editor for `theme` (and the terminal's colour scheme, if one is chosen). */
export function editorPalette(theme: ThemeDef, terminalTheme: string | null): EditorPalette {
  const ed = theme.editor;
  const c = theme.colors;
  const dark = theme.scheme === 'dark';
  const base = baseSyntax(theme, terminalTheme);
  const term = themeColors(terminalTheme, theme);
  const behind = surface(theme, terminalTheme);
  const set = (k: EditorColor) => ed.colors[k];
  // The colours the theme does not set itself keep the contrast the terminal keeps text at:
  // a terminal scheme's grey for faint output (its bright black, which comments take) is
  // drawn brighter in the terminal, and so it is here.
  const minimum = minimumContrast(terminalTheme, theme);
  const page = clear(behind.background) ? c.bg : behind.background;
  const readable = (colour: string) =>
    minimum > 1 && HEX.test(colour) && HEX.test(page)
      ? ensureTextContrast(colour, page, minimum)
      : colour;
  const tokens = Object.fromEntries(
    SYNTAX_TOKENS.map((k) => [
      k,
      { ...ed.tokens[k], color: ed.tokens[k].color ?? readable(base.tokens[k]) },
    ]),
  ) as Record<SyntaxToken, ResolvedStyle>;
  const selection = set('selection');
  const lineHighlight = set('lineHighlight');
  const lineNumber = set('lineNumber');
  const guide = set('indentGuide');
  const find = set('findMatch');
  const findBase = find ?? c.warning;
  return {
    ...behind,
    foreground: tokens.variable.color,
    tokens,
    cursor: set('cursor') ?? term.cursor ?? c.accent,
    selection: selection
      ? seeThrough(selection, 0.35)
      : (term.selectionBackground ?? withAlpha(c.accent, 0.3)),
    lineHighlight: lineHighlight
      ? seeThrough(lineHighlight, 0.08)
      : withAlpha(c.text, dark ? 0.045 : 0.04),
    lineNumber: lineNumber ?? withAlpha(c.textSubtle, 0.75),
    activeLineNumber: set('activeLineNumber') ?? c.text,
    indentGuide: guide ? seeThrough(guide, 0.16) : withAlpha(c.text, 0.08),
    indentGuideActive: guide ? withAlpha(guide.slice(0, 7), 0.45) : withAlpha(c.text, 0.22),
    findMatch: find ? seeThrough(find, 0.45) : withAlpha(c.warning, 0.45),
    findMatchHighlight: withAlpha(findBase.slice(0, 7), 0.22),
    bracketMatch: set('bracketMatch') ?? c.accent,
    brackets: ed.brackets ?? base.brackets,
  };
}
