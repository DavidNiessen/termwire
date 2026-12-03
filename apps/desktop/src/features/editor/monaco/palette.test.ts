// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { BUILTIN_THEMES, defaultTheme } from '@/features/appearance/builtins';
import type { ThemeDef } from '@/features/appearance/model';
import { themeColors } from '@/features/terminal/themes';

import { editorPalette } from './palette';

const withEditor = (theme: ThemeDef, patch: Partial<ThemeDef['editor']>): ThemeDef => ({
  ...theme,
  editor: { ...theme.editor, ...patch },
});

describe('editorPalette', () => {
  it('takes syntax colours from the terminal by default', () => {
    const theme = defaultTheme('dark');
    const term = themeColors(null, theme);
    const p = editorPalette(theme, null);
    expect(p.tokens.keyword.color).toBe(term.magenta);
    expect(p.tokens.string.color).toBe(term.green);
    expect(p.tokens.comment).toMatchObject({ color: term.brightBlack, italic: true, bold: false });
    expect(p.tokens.parameter.italic).toBe(true);
    expect(p.brackets).toHaveLength(6);
  });

  it('follows a chosen terminal colour scheme', () => {
    const theme = defaultTheme('dark');
    expect(editorPalette(theme, 'dracula').tokens.keyword.color).toBe(
      themeColors('dracula', theme).magenta,
    );
  });

  it("takes syntax colours from the app's colours", () => {
    const theme = withEditor(defaultTheme('dark'), { syntax: 'app' });
    const p = editorPalette(theme, null);
    expect(p.tokens.keyword.color).toBe(theme.colors.accentText);
    expect(p.tokens.string.color).toBe(theme.colors.success);
    expect(p.foreground).toBe(theme.colors.text);
  });

  it("puts the theme's own colours and styles on top", () => {
    const base = defaultTheme('dark');
    const theme = withEditor(base, {
      tokens: { ...base.editor.tokens, keyword: { color: '#ff0000', bold: true, italic: false } },
      colors: { ...base.editor.colors, cursor: '#00ff00', selection: '#0000ff' },
      brackets: ['#111111', '#222222', '#333333', '#444444', '#555555', '#666666'],
    });
    const p = editorPalette(theme, null);
    expect(p.tokens.keyword).toEqual({ color: '#ff0000', bold: true, italic: false });
    expect(p.cursor).toBe('#00ff00');
    // A highlight without alpha gets one, so the code under it stays readable.
    expect(p.selection).toMatch(/^#0000ff[0-9a-f]{2}$/);
    expect(p.selection).not.toBe('#0000ffff');
    expect(p.brackets[2]).toBe('#333333');
  });

  it('keeps the alpha of a highlight that has one', () => {
    const base = defaultTheme('dark');
    const theme = withEditor(base, {
      colors: { ...base.editor.colors, lineHighlight: '#ffffff20' },
    });
    expect(editorPalette(theme, null).lineHighlight).toBe('#ffffff20');
  });

  it('paints its own backdrop', () => {
    const base = defaultTheme('dark');
    const solid = editorPalette(withEditor(base, { backdrop: 'solid' }), null);
    expect(solid.background).toMatch(/^#[0-9a-f]{6}$/);
    expect(solid.backdrop).toBe(solid.background);
    const own = editorPalette(
      withEditor(base, {
        backdrop: 'solid',
        colors: { ...base.editor.colors, background: '#102030' },
      }),
      null,
    );
    expect(own.background).toBe('#102030');
    const clear = editorPalette(withEditor(base, { backdrop: 'transparent' }), null);
    expect(clear).toMatchObject({ background: '#00000000', backdrop: 'transparent' });
    const tinted = editorPalette(withEditor(base, { backdrop: 'tinted', opacity: 0.4 }), null);
    expect(tinted.background).toBe('#00000000');
    expect(tinted.backdrop).toContain('40%');
  });

  it('is like the terminal by default', () => {
    // Graphite: the terminal in its own solid colours.
    const graphite = BUILTIN_THEMES.find((t) => t.id === 'graphite');
    if (!graphite) throw new Error('no graphite');
    const p = editorPalette(graphite, null);
    expect(p.background).toBe(themeColors(null, graphite).background);
  });
});
