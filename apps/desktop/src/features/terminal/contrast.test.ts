// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { contrast } from '@/features/appearance/color';

import {
  dimContrast,
  dimmed,
  drawnContrast,
  ensureTextContrast,
  mutedText,
  readableText,
} from './contrast';

describe('terminal text contrast', () => {
  it("adjusts colours exactly as xterm's minimumContrastRatio does", () => {
    // Reference values from xterm's rgba.ensureContrastRatio.
    expect(ensureTextContrast('#98c379', '#fafafa', 4.5)).toBe('#587146');
    expect(ensureTextContrast('#25a466', '#f7f7fa', 4.5)).toBe('#1a7648');
    expect(ensureTextContrast('#55516c', '#0c0b10', 4.5)).toBe('#848195');
    // Neither way is enough: the better one.
    expect(ensureTextContrast('#808080', '#808080', 7)).toBe('#000000');
    // Already readable: unchanged.
    expect(ensureTextContrast('#000000', '#ffffff', 4.5)).toBe('#000000');
  });

  it("blends dim text half-way, as xterm's rgba.blend", () => {
    expect(dimmed('#25a466', '#f7f7fa')).toBe('#8ecdb0');
  });

  it('keeps dim text at 3:1, under normal text and at least half of it', () => {
    expect(dimContrast(1)).toBe(1);
    expect(dimContrast(2)).toBe(2);
    expect(dimContrast(4.5)).toBe(3);
    expect(dimContrast(7)).toBe(3.5);
  });

  it('keeps text readable, dim text fainter but readable too', () => {
    for (const [fg, bg] of [
      ['#25a466', '#f7f7fa'],
      ['#e5c07b', '#fafafa'],
      ['#55516c', '#0c0b10'],
      ['#5fd69b', '#0c0b10'],
    ] as const) {
      expect(drawnContrast(fg, bg, 4.5)).toBeGreaterThanOrEqual(4.5);
      const dim = drawnContrast(fg, bg, 4.5, true);
      expect(dim).toBeGreaterThanOrEqual(3);
      expect(dim).toBeLessThanOrEqual(drawnContrast(fg, bg, 4.5));
    }
  });

  it('draws the palette as it is at a minimum of 1', () => {
    expect(readableText('#e5c07b', '#fafafa', 1)).toBeNull();
    expect(readableText('#e5c07b', '#fafafa', 1, true)).toBeNull();
    expect(drawnContrast('#e5c07b', '#fafafa', 1)).toBeCloseTo(contrast('#e5c07b', '#fafafa'));
  });
});

describe('muted text beside the terminal', () => {
  it('is the mix asked for where it is readable enough', () => {
    // Black on white, half-way: #808080 (3.9:1) is under 4.5:1 and made darker; nothing
    // enforced keeps it.
    expect(mutedText('#000000', '#ffffff', 1, 0.5)).toBe('#808080');
    expect(contrast(mutedText('#000000', '#ffffff', 4.5, 0.5), '#ffffff')).toBeGreaterThanOrEqual(
      4.5,
    );
  });

  it('keeps the minimum contrast on every theme, and stays dimmer than the text', () => {
    // Graphite's terminal (the chips measured 4.06:1 at 55%), and a low-contrast pair.
    for (const [fg, bg] of [
      ['#e6e6e6', '#1f1f1f'],
      ['#93a1a1', '#002b36'],
      ['#586e75', '#fdf6e3'],
    ] as const) {
      for (const share of [0.45, 0.55]) {
        const muted = mutedText(fg, bg, 4.5, share);
        expect(contrast(muted, bg)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(muted, bg)).toBeLessThanOrEqual(contrast(fg, bg));
      }
    }
  });
});
