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

  it('draws the default theme in the colour of its panes', () => {
    const c = themeColors(null, dark);
    expect(c.background).toBe(dark.colors.panel);
    expect(terminalBackdrop(null, dark)).toBe(dark.colors.panel);
    expect(c.cursor).toBe(dark.colors.accent);
    expect(themeColors(null, light).background).toBe(light.colors.panel);
    expect(terminalBackdrop(null, light)).toBe(light.colors.panel);
  });

  it('keeps the Pulse look: see-through, in the accent colour', () => {
    const pulse = BUILTIN_THEMES.find((t) => t.id === 'pulse-iris')!;
    const pulseLight = BUILTIN_THEMES.find((t) => t.id === 'pulse-iris-light')!;
    const c = themeColors(null, pulse);
    // See-through, in about the colour behind it (the app background, darkened by the tint).
    expect(c.background).toBe('#0c0b1100');
    expect(c.cursor).toBe('#b3a6ff');
    expect(c.cursorAccent).toBe('#0d0c12');
    expect(terminalBackdrop(null, pulse)).toBe(
      'color-mix(in oklab, color-mix(in oklab, var(--bg) 82%, black) 50%, transparent)',
    );
    expect(minimumContrast(null, pulse)).toBe(4.5);
    expect(themeColors(null, pulseLight).background).toBe('#f7f7fa');
    expect(terminalBackdrop(null, pulseLight)).toBe('#f7f7fa');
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

  it('keeps the colours of its own schemes vivid, bright ones too', () => {
    // OKLCH chroma: the pastel bright colours bold text was drawn in had 0.085 to 0.14.
    const chroma = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => {
        const v = parseInt(hex.slice(i, i + 2), 16) / 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      }) as [number, number, number];
      const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
      const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
      const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787995 * b);
      const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
      const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
      return Math.hypot(A, B);
    };
    const hues = ['Red', 'Green', 'Yellow', 'Blue', 'Magenta', 'Cyan'] as const;
    for (const id of ['pulse', 'midnight', 'ember', 'glacier']) {
      const c = TERMINAL_THEMES.find((t) => t.id === id)!.colors as Record<string, string>;
      for (const h of hues) {
        expect(chroma(c[h.toLowerCase()] ?? ''), `${id} ${h}`).toBeGreaterThanOrEqual(0.11);
        expect(chroma(c[`bright${h}`] ?? ''), `${id} bright ${h}`).toBeGreaterThanOrEqual(0.11);
      }
    }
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
