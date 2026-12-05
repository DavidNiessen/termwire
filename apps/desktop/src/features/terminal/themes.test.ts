// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { BUILTIN_THEMES, defaultTheme } from '@/features/appearance/builtins';
import { luminance } from '@/features/appearance/color';

import { drawnContrast } from './contrast';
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
    // See-through, in about the colour behind it (the app background, darkened by the tint).
    expect(c.background).toBe('#0c0b1100');
    expect(c.cursor).toBe('#b3a6ff');
    expect(c.cursorAccent).toBe('#0d0c12');
    expect(terminalBackdrop(null, dark)).toBe(
      'color-mix(in oklab, color-mix(in oklab, var(--bg) 82%, black) 50%, transparent)',
    );
    expect(minimumContrast(null, dark)).toBe(4.5);
    expect(themeColors(null, light).background).toBe('#f7f7fa');
    expect(terminalBackdrop(null, light)).toBe('#f7f7fa');
  });

  it("draws a chosen scheme on its own background, at the theme's minimum contrast", () => {
    expect(themeColors('dracula', dark).background).toBe('#282a36');
    expect(terminalBackdrop('dracula', dark)).toBe('#282a36');
    expect(minimumContrast('dracula', dark)).toBe(4.5);
    const asIs = { ...dark, terminal: { ...dark.terminal, minimumContrast: 1 } };
    expect(minimumContrast('dracula', asIs)).toBe(1);
    // Pulse chosen over another palette is never drawn as it is: its light variant is too pale.
    const graphite = BUILTIN_THEMES.find((t) => t.id === 'graphite')!;
    const graphiteAsIs = { ...graphite, terminal: { ...graphite.terminal, minimumContrast: 1 } };
    expect(minimumContrast('pulse', graphiteAsIs)).toBe(4.5);
  });

  it('keeps every colour of every scheme readable in every built-in theme', () => {
    const names = [
      'foreground',
      ...['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'].flatMap((n) => [
        n,
        `bright${n[0]?.toUpperCase() ?? ''}${n.slice(1)}`,
      ]),
    ] as const;
    const failures: string[] = [];
    for (const app of BUILTIN_THEMES) {
      for (const id of [null, ...TERMINAL_THEMES.map((t) => t.id)]) {
        const c = themeColors(id, app) as Record<string, string | undefined>;
        const bg = (c.background ?? '').slice(0, 7);
        const min = minimumContrast(id, app);
        expect(min).toBeGreaterThanOrEqual(4.5);
        for (const n of names) {
          const fg = (c[n] ?? '').slice(0, 7);
          const normal = drawnContrast(fg, bg, min);
          const dim = drawnContrast(fg, bg, min, true);
          if (normal < min || dim < 3) {
            failures.push(`${app.id}/${id ?? 'own'} ${n}: ${normal.toFixed(2)} ${dim.toFixed(2)}`);
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it('measures contrast against what shows through a see-through backdrop', () => {
    // A light theme with a tinted terminal: xterm must darken faint text, not lighten it as it
    // would against black.
    const tinted = { ...light, terminal: { ...light.terminal, backdrop: 'tinted' as const } };
    const bg = themeColors(null, tinted).background ?? '';
    expect(bg).toMatch(/^#[0-9a-f]{6}00$/);
    expect(luminance(bg.slice(0, 7))).toBeGreaterThan(0.6);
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
    expect(themeColors(null, clear).background).toBe('#1f1f1f00');
    expect(terminalBackdrop(null, clear)).toBe('transparent');
  });
});
