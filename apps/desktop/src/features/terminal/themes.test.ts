// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { BUILTIN_THEMES, defaultTheme } from '@/features/appearance/builtins';

import { TERMINAL_THEMES, minimumContrast, terminalBackdrop, themeColors } from './themes';

const dark = defaultTheme('dark');
const light = defaultTheme('light');

describe('terminal theme colours', () => {
  it('draws the scrollbar in the text colour and no ruler edge', () => {
    for (const app of [dark, light]) {
      for (const th of TERMINAL_THEMES) {
        const c = themeColors(th.id, app);
        const fg = (c.foreground ?? '').slice(0, 7);
        expect(c.scrollbarSliderBackground?.startsWith(fg)).toBe(true);
        expect(c.scrollbarSliderHoverBackground?.startsWith(fg)).toBe(true);
        expect(c.scrollbarSliderActiveBackground?.startsWith(fg)).toBe(true);
        // xterm's default is a white line down the left edge of the overview ruler.
        expect(c.overviewRulerBorder).toBe('#00000000');
      }
    }
    // Light Pulse: a dark slider, not xterm's white one.
    expect(themeColors('pulse', light).scrollbarSliderBackground).toMatch(/^#[0-5][0-9a-f]{5}33$/i);
  });

  it('keeps the default look: see-through Pulse in the accent colour', () => {
    const c = themeColors(null, dark);
    expect(c.background).toBe('#00000000');
    expect(c.cursor).toBe('#b3a6ff');
    expect(c.cursorAccent).toBe('#0d0c12');
    expect(terminalBackdrop(null, dark)).toBe(
      'color-mix(in oklab, color-mix(in oklab, var(--bg) 82%, black) 50%, transparent)',
    );
    expect(minimumContrast(null, dark)).toBe(4.5);
    expect(themeColors(null, light).background).toBe('#f7f7fa');
    expect(terminalBackdrop(null, light)).toBe('#f7f7fa');
  });

  it('draws a chosen scheme as it is, on its own background', () => {
    expect(themeColors('dracula', dark).background).toBe('#282a36');
    expect(terminalBackdrop('dracula', dark)).toBe('#282a36');
    expect(minimumContrast('dracula', dark)).toBe(1);
  });

  it("uses a theme's own palette and cursor", () => {
    const graphite = BUILTIN_THEMES.find((t) => t.id === 'graphite')!;
    expect(themeColors(null, graphite).background).toBe('#1f1f1f');
    expect(themeColors(null, graphite).red).toBe('#cd3131');
    const cursor = { ...graphite, terminal: { ...graphite.terminal, cursor: '#ff0000' } };
    expect(themeColors(null, cursor).cursor).toBe('#ff0000');
    const clear = {
      ...graphite,
      terminal: { ...graphite.terminal, backdrop: 'transparent' as const },
    };
    expect(themeColors(null, clear).background).toBe('#00000000');
    expect(terminalBackdrop(null, clear)).toBe('transparent');
  });
});
