// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { defaultTheme } from '@/features/appearance/builtins';
import type { ThemeDef } from '@/features/appearance/model';

import { buildTheme } from './theme';

const withEditor = (theme: ThemeDef, patch: Partial<ThemeDef['editor']>): ThemeDef => ({
  ...theme,
  editor: { ...theme.editor, ...patch },
});

/** The colours that cover code scrolled under them. */
const COVERS = [
  'editorStickyScroll.background',
  'editorStickyScrollGutter.background',
  'minimap.background',
  'peekViewEditor.background',
  'peekViewEditorGutter.background',
  'peekViewEditorStickyScroll.background',
  'peekViewEditorStickyScrollGutter.background',
];

const opaque = (colors: Record<string, string>) =>
  Object.fromEntries(COVERS.map((k) => [k, /^#[0-9a-f]{6}ff$/i.test(colors[k] ?? '')]));

describe('buildTheme', () => {
  const all = Object.fromEntries(COVERS.map((k) => [k, true]));

  it('covers scrolled code, line numbers included, over a see-through editor', () => {
    const theme = withEditor(defaultTheme('dark'), { backdrop: 'transparent' });
    const t = buildTheme({ scheme: 'dark', theme, terminalTheme: null });
    expect(t.colors['editor.background']).toBe('#00000000');
    expect(opaque(t.colors)).toEqual(all);
  });

  it('covers scrolled code over a translucent editor background', () => {
    const theme = withEditor(defaultTheme('dark'), {
      backdrop: 'solid',
      colors: { ...defaultTheme('dark').editor.colors, background: '#1e1e2e99' },
    });
    const t = buildTheme({ scheme: 'dark', theme, terminalTheme: null });
    expect(t.colors['editor.background']).toBe('#1e1e2e99');
    expect(opaque(t.colors)).toEqual(all);
  });

  it('keeps an opaque editor background as it is', () => {
    const theme = withEditor(defaultTheme('dark'), {
      backdrop: 'solid',
      colors: { ...defaultTheme('dark').editor.colors, background: '#1e1e2e' },
    });
    const t = buildTheme({ scheme: 'dark', theme, terminalTheme: null });
    expect(t.colors['editorStickyScroll.background']).toBe('#1e1e2eff');
    expect(t.colors['editorStickyScrollGutter.background']).toBe('#1e1e2eff');
  });
});
