// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The editor's colours. Widgets, lists and borders come from the app's design tokens; the code,
 * cursor, selection, line numbers, guides and brackets from the theme's editor colours
 * (palette.ts). Re-applied when the app theme or the terminal colour scheme changes.
 */
import type { editor } from 'monaco-editor';

import { SYNTAX_TOKENS, type SyntaxToken, type ThemeDef } from '@/features/appearance/model';

import type { MonacoApi } from './loader';
import { editorPalette } from './palette';

export const THEME_NAME = 'termwire';

let probe: CanvasRenderingContext2D | null = null;

/** A CSS colour (any syntax, `var(…)` resolved by the caller) as `#rrggbbaa`. */
function toHex(css: string, fallback: string): string {
  if (/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(css)) return css.length === 7 ? `${css}ff` : css;
  if (typeof document === 'undefined') return fallback;
  if (!probe) {
    const c = document.createElement('canvas');
    c.width = 1;
    c.height = 1;
    probe = c.getContext('2d', { willReadFrequently: true });
  }
  if (!probe) return fallback;
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = '#00000000';
  probe.fillStyle = css;
  probe.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0, a = 0] = probe.getImageData(0, 0, 1, 1).data;
  const hex = (n: number) => n.toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}${hex(a)}`;
}

/** The computed value of a CSS custom property of the document, as `#rrggbbaa`. */
function token(name: string, fallback: string): string {
  if (typeof document === 'undefined') return fallback;
  const el = document.createElement('span');
  el.style.color = `var(${name})`;
  el.style.display = 'none';
  document.body.appendChild(el);
  const value = getComputedStyle(el).color;
  el.remove();
  return toHex(value || fallback, fallback);
}

/** `#rrggbb` + alpha (0–1). */
function alpha(hex: string, a: number): string {
  const rgb = hex.slice(0, 7);
  return `${rgb}${Math.round(Math.max(0, Math.min(1, a)) * 255)
    .toString(16)
    .padStart(2, '0')}`;
}

/** Monaco token colours want `rrggbb` without the hash. */
const fg = (hex: string) => hex.slice(1, 7);

/** A colour over an opaque base (Monaco's sticky scroll and minimap want opaque colours). */
function over(top: string, base: string): string {
  const p = (h: string, i: number) => parseInt(h.slice(i, i + 2), 16);
  const a = p(top, 7) / 255;
  const mix = (i: number) =>
    Math.round(p(top, i) * a + p(base, i) * (1 - a))
      .toString(16)
      .padStart(2, '0');
  return `#${mix(1)}${mix(3)}${mix(5)}ff`;
}

export interface ThemeInput {
  scheme: 'dark' | 'light';
  /** The app theme (its `editor` part: the editor's colours). */
  theme: ThemeDef;
  /** Terminal colour scheme chosen in the terminal settings (null: the theme's). */
  terminalTheme: string | null;
}

/** What to paint behind the editor (CSS; may be see-through over the app's background). */
export function editorBackdrop(input: ThemeInput): string {
  return editorPalette(input.theme, input.terminalTheme).backdrop;
}

/** Monaco's font style of a token: `italic bold`, or '' for none. */
function styleOf(s: { bold: boolean; italic: boolean }): string {
  return [s.italic ? 'italic' : '', s.bold ? 'bold' : ''].filter(Boolean).join(' ');
}

/** Monaco token rules of each kind of code (`token` prefixes Monaco and language servers use). */
const TOKEN_RULES: Record<SyntaxToken, string[]> = {
  comment: ['comment', 'comment.doc'],
  keyword: ['keyword', 'keyword.flow', 'storage'],
  string: ['string', 'string.value', 'attribute.value', 'variable.source'],
  number: ['number', 'number.hex'],
  constant: ['constant', 'variable.predefined', 'macro', 'enumMember'],
  type: [
    'type',
    'type.identifier',
    'namespace',
    'class',
    'interface',
    'enum',
    'struct',
    'typeParameter',
  ],
  function: ['function', 'predefined', 'method'],
  variable: ['identifier'],
  parameter: ['parameter'],
  property: ['variable', 'string.key', 'key', 'property'],
  tag: ['tag', 'metatag'],
  attribute: ['attribute.name', 'annotation'],
  regexp: ['regexp', 'string.escape'],
  operator: ['operator', 'operators'],
  punctuation: ['delimiter', 'delimiter.bracket'],
  invalid: ['invalid'],
};

/** Builds the Monaco theme for `input`. */
export function buildTheme(input: ThemeInput): editor.IStandaloneThemeData {
  const dark = input.scheme === 'dark';
  const p = editorPalette(input.theme, input.terminalTheme);
  const c = (v: string, f: string) => toHex(v, f);
  const page = token('--bg', dark ? '#0d0c12ff' : '#eef0f5ff');
  const text = token('--text', dark ? '#f5f7faff' : '#0b0f12ff');
  const muted = token('--text-muted', dark ? '#aeb5bfff' : '#4a5260ff');
  const subtle = token('--text-subtle', dark ? '#9ea5aeff' : '#585f6bff');
  const accent = token('--accent', dark ? '#b3a6ffff' : '#5b47e0ff');
  const success = token('--success', '#4ade80ff');
  const warning = token('--warning', '#fbbf24ff');
  const danger = token('--danger', '#f98383ff');
  const info = token('--info', '#8ec5ffff');
  const border = token('--border-strong', dark ? '#ffffff21' : '#0b0f1221');
  const pop = over(token('--glass-pop', dark ? '#1a1a22ee' : '#ffffffdd'), page);

  // The editor background: its own, or see-through to the backdrop behind it.
  const background = c(p.background, '#00000000');
  // What covers the code (sticky scroll, its gutter, the minimap): always opaque, else the
  // lines scrolled under it show through. A see-through or translucent background (a terminal
  // colour scheme with an alpha) is laid over the page's colour.
  const pageSolid = over(alpha(page, 0.92), '#000000ff');
  const solid = background.endsWith('ff') ? background : over(background, pageSolid);
  const foreground = c(p.foreground, text);

  const rules: editor.ITokenThemeRule[] = [
    { token: '', foreground: fg(foreground) },
    ...SYNTAX_TOKENS.flatMap((kind) => {
      const s = p.tokens[kind];
      const color = fg(c(s.color, foreground));
      return TOKEN_RULES[kind].map((t) => ({ token: t, foreground: color, fontStyle: styleOf(s) }));
    }),
    { token: 'emphasis', fontStyle: 'italic' },
    { token: 'strong', fontStyle: 'bold' },
    { token: 'keyword.md', foreground: fg(c(p.tokens.keyword.color, accent)), fontStyle: 'bold' },
    {
      token: 'string.link.md',
      foreground: fg(c(p.tokens.function.color, info)),
      fontStyle: 'underline',
    },
  ];

  const hover = alpha(text, dark ? 0.07 : 0.05);
  const selected = alpha(accent, dark ? 0.22 : 0.18);
  const selection = c(p.selection, alpha(accent, 0.3));
  const bracketMatch = c(p.bracketMatch, accent);
  const findMatch = c(p.findMatch, alpha(warning, 0.45));

  return {
    base: dark ? 'vs-dark' : 'vs',
    inherit: true,
    rules,
    colors: {
      'editor.background': background,
      'editor.foreground': foreground,
      'editorGutter.background': background,
      // Opaque: long lines run on under the minimap, which must cover them.
      'minimap.background': solid,
      'editorStickyScroll.background': solid,
      // Its line numbers too (by default the gutter's colour, see-through like the editor's).
      'editorStickyScrollGutter.background': solid,
      'editorStickyScrollHover.background': over(hover, solid),
      'editorStickyScroll.shadow': alpha('#000000', dark ? 0.4 : 0.12),
      'editorCursor.foreground': c(p.cursor, accent),
      'editor.selectionBackground': selection,
      'editor.inactiveSelectionBackground': alpha(selection, 0.5),
      'editor.selectionHighlightBackground': alpha(accent, 0.16),
      'editor.wordHighlightBackground': alpha(accent, 0.14),
      'editor.wordHighlightStrongBackground': alpha(accent, 0.22),
      'editor.findMatchBackground': findMatch,
      'editor.findMatchHighlightBackground': c(p.findMatchHighlight, alpha(warning, 0.22)),
      'editor.lineHighlightBackground': c(p.lineHighlight, alpha(text, 0.04)),
      'editor.lineHighlightBorder': '#00000000',
      'editorLineNumber.foreground': c(p.lineNumber, alpha(subtle, 0.75)),
      'editorLineNumber.activeForeground': c(p.activeLineNumber, text),
      'editorIndentGuide.background1': c(p.indentGuide, alpha(text, 0.08)),
      'editorIndentGuide.activeBackground1': c(p.indentGuideActive, alpha(text, 0.22)),
      'editorWhitespace.foreground': alpha(text, 0.18),
      'editorRuler.foreground': alpha(text, 0.08),
      'editorBracketMatch.background': alpha(bracketMatch, 0.18),
      'editorBracketMatch.border': alpha(bracketMatch, 0.6),
      'editorBracketHighlight.foreground1': c(p.brackets[0] ?? accent, accent),
      'editorBracketHighlight.foreground2': c(p.brackets[1] ?? accent, accent),
      'editorBracketHighlight.foreground3': c(p.brackets[2] ?? accent, accent),
      'editorBracketHighlight.foreground4': c(p.brackets[3] ?? accent, accent),
      'editorBracketHighlight.foreground5': c(p.brackets[4] ?? accent, accent),
      'editorBracketHighlight.foreground6': c(p.brackets[5] ?? accent, accent),
      'editorError.foreground': danger,
      'editorWarning.foreground': warning,
      'editorInfo.foreground': info,
      'editorGutter.addedBackground': success,
      'editorGutter.modifiedBackground': info,
      'editorGutter.deletedBackground': danger,
      'diffEditor.insertedTextBackground': alpha(success, 0.16),
      'diffEditor.removedTextBackground': alpha(danger, 0.16),
      'diffEditor.insertedLineBackground': alpha(success, 0.08),
      'diffEditor.removedLineBackground': alpha(danger, 0.08),
      'editorOverviewRuler.border': '#00000000',
      'scrollbar.shadow': '#00000000',
      'scrollbarSlider.background': alpha(text, 0.14),
      'scrollbarSlider.hoverBackground': alpha(text, 0.24),
      'scrollbarSlider.activeBackground': alpha(text, 0.32),
      focusBorder: alpha(accent, 0.7),
      foreground: text,
      descriptionForeground: muted,
      'widget.shadow': alpha('#000000', dark ? 0.45 : 0.15),
      'widget.border': border,
      'editorWidget.background': pop,
      'editorWidget.foreground': text,
      'editorWidget.border': border,
      'editorHoverWidget.background': pop,
      'editorHoverWidget.border': border,
      'editorSuggestWidget.background': pop,
      'editorSuggestWidget.border': border,
      'editorSuggestWidget.foreground': text,
      'editorSuggestWidget.selectedBackground': selected,
      'editorSuggestWidget.highlightForeground': accent,
      'editorSuggestWidget.focusHighlightForeground': accent,
      'editorCodeLens.foreground': subtle,
      'editorLink.activeForeground': accent,
      'editorMarkerNavigation.background': pop,
      // The peek window (Ctrl+click with several results, references): a panel like the app's
      // others, its title and results over the code it shows, matches marked like selections.
      'peekView.border': alpha(accent, 0.45),
      'peekViewTitle.background': over(alpha(text, dark ? 0.05 : 0.035), solid),
      'peekViewTitleLabel.foreground': text,
      'peekViewTitleDescription.foreground': subtle,
      'peekViewEditor.background': solid,
      'peekViewEditorGutter.background': solid,
      'peekViewEditorStickyScroll.background': solid,
      'peekViewEditorStickyScrollGutter.background': solid,
      'peekViewEditor.matchHighlightBackground': alpha(accent, 0.22),
      'peekViewEditor.matchHighlightBorder': '#00000000',
      'peekViewResult.background': over(alpha(text, dark ? 0.03 : 0.025), solid),
      'peekViewResult.fileForeground': text,
      'peekViewResult.lineForeground': muted,
      'peekViewResult.matchHighlightBackground': alpha(accent, 0.3),
      'peekViewResult.selectionBackground': selected,
      'peekViewResult.selectionForeground': text,
      'input.background': alpha(text, dark ? 0.06 : 0.04),
      'input.border': border,
      'input.foreground': text,
      'inputOption.activeBorder': accent,
      'inputOption.activeBackground': alpha(accent, 0.2),
      'list.hoverBackground': hover,
      'list.activeSelectionBackground': selected,
      'list.activeSelectionForeground': text,
      'list.inactiveSelectionBackground': alpha(accent, 0.12),
      'list.focusBackground': selected,
      'list.highlightForeground': accent,
      // No outline around the focused row (the selection colour shows it).
      'list.focusOutline': '#00000000',
      'list.focusAndSelectionOutline': '#00000000',
      'list.inactiveFocusOutline': '#00000000',
      'quickInput.background': pop,
      'quickInput.foreground': text,
      'quickInputList.focusBackground': selected,
      'pickerGroup.foreground': accent,
      'pickerGroup.border': border,
      'menu.background': pop,
      'menu.foreground': text,
      'menu.selectionBackground': selected,
      'menu.separatorBackground': border,
      'badge.background': accent,
      'badge.foreground': token('--accent-fg', '#0f0b1fff'),
      'button.background': accent,
      'button.foreground': token('--accent-fg', '#0f0b1fff'),
      'textLink.foreground': accent,
      'editorInlayHint.background': alpha(text, 0.06),
      'editorInlayHint.foreground': subtle,
    },
  };
}

/** Defines and applies the theme. */
export function applyTheme(monaco: MonacoApi, input: ThemeInput): void {
  monaco.editor.defineTheme(THEME_NAME, buildTheme(input));
  monaco.editor.setTheme(THEME_NAME);
}
