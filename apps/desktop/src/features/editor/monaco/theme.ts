// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The editor's colours. The chrome (widgets, lists, borders, line numbers) comes from the app's
 * design tokens; syntax colours come from the terminal theme (so code in the editor looks like
 * code in the terminal) or from the app's own palette. Re-applied when the app theme or the
 * terminal colour scheme changes.
 */
import type { editor } from 'monaco-editor';

import type { ThemeDef } from '@/features/appearance/model';

import { terminalBackdrop, themeColors } from '../../terminal/themes';
import type { MonacoApi } from './loader';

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
  /** The app theme. */
  theme: ThemeDef;
  /** Terminal colour scheme chosen in the terminal settings (null: the theme's). */
  terminalTheme: string | null;
  colors: 'terminal' | 'app';
}

/** What to paint behind the editor (CSS; may be see-through over the app's glow). */
export function editorBackdrop(input: ThemeInput): string {
  return terminalBackdrop(input.terminalTheme, input.theme);
}

/** Builds the Monaco theme for `input`. */
export function buildTheme(input: ThemeInput): editor.IStandaloneThemeData {
  const dark = input.scheme === 'dark';
  const term = themeColors(input.terminalTheme, input.theme);
  const c = (v: string | undefined, f: string) => toHex(v ?? f, f);
  const page = token('--bg', dark ? '#0d0c12ff' : '#eef0f5ff');
  const text = token('--text', dark ? '#f5f7faff' : '#0b0f12ff');
  const muted = token('--text-muted', dark ? '#aeb5bfff' : '#4a5260ff');
  const subtle = token('--text-subtle', dark ? '#8a929dff' : '#5f6774ff');
  const accent = token('--accent', dark ? '#b3a6ffff' : '#5b47e0ff');
  const success = token('--success', '#4ade80ff');
  const warning = token('--warning', '#fbbf24ff');
  const danger = token('--danger', '#f87171ff');
  const info = token('--info', '#8ec5ffff');
  const border = token('--border-strong', dark ? '#ffffff21' : '#0b0f1221');
  const pop = over(token('--glass-pop', dark ? '#1a1a22ee' : '#ffffffdd'), page);

  // The editor background: the terminal's, or see-through where the terminal is (Pulse, dark).
  const termBg = c(term.background, page);
  const seeThrough = termBg.endsWith('00');
  const background = seeThrough ? '#00000000' : termBg;
  const solid = seeThrough ? over(alpha(page, 0.92), '#000000ff') : termBg;
  const foreground = c(term.foreground, text);

  const syntax =
    input.colors === 'terminal'
      ? {
          comment: c(term.brightBlack, subtle),
          keyword: c(term.magenta, accent),
          string: c(term.green, success),
          number: c(term.yellow, warning),
          type: c(term.cyan, info),
          func: c(term.blue, info),
          tag: c(term.red, danger),
          attr: c(term.yellow, warning),
          regexp: c(term.brightCyan, info),
          constant: c(term.brightRed, warning),
          invalid: c(term.red, danger),
          variable: foreground,
          key: c(term.blue, info),
          operator: c(term.cyan, muted),
        }
      : {
          comment: subtle,
          keyword: accent,
          string: success,
          number: warning,
          type: info,
          func: info,
          tag: accent,
          attr: warning,
          regexp: info,
          constant: warning,
          invalid: danger,
          variable: text,
          key: info,
          operator: muted,
        };

  const rules: editor.ITokenThemeRule[] = [
    { token: '', foreground: fg(foreground) },
    { token: 'comment', foreground: fg(syntax.comment), fontStyle: 'italic' },
    { token: 'comment.doc', foreground: fg(syntax.comment), fontStyle: 'italic' },
    { token: 'keyword', foreground: fg(syntax.keyword) },
    { token: 'keyword.flow', foreground: fg(syntax.keyword) },
    { token: 'storage', foreground: fg(syntax.keyword) },
    { token: 'string', foreground: fg(syntax.string) },
    { token: 'string.escape', foreground: fg(syntax.regexp) },
    { token: 'string.key', foreground: fg(syntax.key) },
    { token: 'string.value', foreground: fg(syntax.string) },
    { token: 'number', foreground: fg(syntax.number) },
    { token: 'number.hex', foreground: fg(syntax.number) },
    { token: 'constant', foreground: fg(syntax.constant) },
    { token: 'regexp', foreground: fg(syntax.regexp) },
    { token: 'type', foreground: fg(syntax.type) },
    { token: 'type.identifier', foreground: fg(syntax.type) },
    { token: 'identifier', foreground: fg(syntax.variable) },
    { token: 'variable', foreground: fg(syntax.key) },
    { token: 'variable.predefined', foreground: fg(syntax.constant) },
    { token: 'predefined', foreground: fg(syntax.func) },
    { token: 'function', foreground: fg(syntax.func) },
    { token: 'tag', foreground: fg(syntax.tag) },
    { token: 'metatag', foreground: fg(syntax.tag) },
    { token: 'attribute.name', foreground: fg(syntax.attr) },
    { token: 'attribute.value', foreground: fg(syntax.string) },
    { token: 'key', foreground: fg(syntax.key) },
    { token: 'delimiter', foreground: fg(muted) },
    { token: 'delimiter.bracket', foreground: fg(muted) },
    { token: 'operator', foreground: fg(syntax.operator) },
    { token: 'operators', foreground: fg(syntax.operator) },
    { token: 'annotation', foreground: fg(syntax.attr) },
    { token: 'invalid', foreground: fg(syntax.invalid) },
    { token: 'emphasis', fontStyle: 'italic' },
    { token: 'strong', fontStyle: 'bold' },
    { token: 'keyword.md', foreground: fg(syntax.keyword), fontStyle: 'bold' },
    { token: 'string.link.md', foreground: fg(syntax.func), fontStyle: 'underline' },
    { token: 'variable.source', foreground: fg(syntax.string) },
    // Semantic tokens from language servers.
    { token: 'namespace', foreground: fg(syntax.type) },
    { token: 'class', foreground: fg(syntax.type) },
    { token: 'interface', foreground: fg(syntax.type) },
    { token: 'enum', foreground: fg(syntax.type) },
    { token: 'struct', foreground: fg(syntax.type) },
    { token: 'typeParameter', foreground: fg(syntax.type) },
    { token: 'method', foreground: fg(syntax.func) },
    { token: 'macro', foreground: fg(syntax.constant) },
    { token: 'parameter', foreground: fg(syntax.variable), fontStyle: 'italic' },
    { token: 'property', foreground: fg(syntax.key) },
    { token: 'enumMember', foreground: fg(syntax.constant) },
  ];

  const hover = alpha(text, dark ? 0.07 : 0.05);
  const selected = alpha(accent, dark ? 0.22 : 0.18);
  const selection = c(term.selectionBackground, alpha(accent, 0.3));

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
      'editorStickyScrollHover.background': over(hover, solid),
      'editorStickyScroll.shadow': alpha('#000000', dark ? 0.4 : 0.12),
      'editorCursor.foreground': c(term.cursor, accent),
      'editor.selectionBackground': selection,
      'editor.inactiveSelectionBackground': alpha(selection, 0.5),
      'editor.selectionHighlightBackground': alpha(accent, 0.16),
      'editor.wordHighlightBackground': alpha(accent, 0.14),
      'editor.wordHighlightStrongBackground': alpha(accent, 0.22),
      'editor.findMatchBackground': alpha(warning, 0.45),
      'editor.findMatchHighlightBackground': alpha(warning, 0.22),
      'editor.lineHighlightBackground': alpha(text, dark ? 0.045 : 0.04),
      'editor.lineHighlightBorder': '#00000000',
      'editorLineNumber.foreground': alpha(subtle, 0.75),
      'editorLineNumber.activeForeground': text,
      'editorIndentGuide.background1': alpha(text, 0.08),
      'editorIndentGuide.activeBackground1': alpha(text, 0.22),
      'editorWhitespace.foreground': alpha(text, 0.18),
      'editorRuler.foreground': alpha(text, 0.08),
      'editorBracketMatch.background': alpha(accent, 0.18),
      'editorBracketMatch.border': alpha(accent, 0.6),
      'editorBracketHighlight.foreground1': c(term.yellow, warning),
      'editorBracketHighlight.foreground2': c(term.magenta, accent),
      'editorBracketHighlight.foreground3': c(term.cyan, info),
      'editorBracketHighlight.foreground4': c(term.green, success),
      'editorBracketHighlight.foreground5': c(term.blue, info),
      'editorBracketHighlight.foreground6': c(term.red, danger),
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
