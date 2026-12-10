// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * How text colours are kept readable on their background: the terminal's minimum contrast.
 *
 * xterm enforces `minimumContrastRatio` when it draws a cell; text drawn outside it (the cards
 * of the block view, the jobs bar, previews) goes through the same steps here, so it looks the
 * same as in the terminal. `ensureTextContrast` is xterm's own algorithm (`rgba.ensureContrastRatio`
 * in xterm's `common/Color.ts`), and dim text follows the rule our xterm patch gives it (see
 * `patches/@xterm__xterm@6.0.0.patch` and `patches/@xterm__addon-webgl@0.19.0.patch`).
 */
import { contrast, luminance, parseHex, toHex } from '@/features/appearance/color';

/** The contrast normal text keeps unless a theme says otherwise (WCAG AA). */
export const DEFAULT_MINIMUM_CONTRAST = 4.5;

/** The contrast dim text keeps at least, while a minimum is enforced (as muted text in the app). */
export const DIM_CONTRAST = 3;

/**
 * Alpha of dim text over its background: xterm draws it at half opacity (`DIM_OPACITY`), as
 * `0x80` in its 8-bit colours.
 */
const DIM_ALPHA = 0x80 / 0xff;

/**
 * The contrast dim text keeps when normal text keeps `minimum`: 3:1, never more than normal text
 * and at least half of it (so 7:1 keeps dim text at 3.5:1). `1` enforces nothing, as `minimum`.
 */
export function dimContrast(minimum: number): number {
  if (minimum <= 1) return 1;
  return Math.min(minimum, Math.max(DIM_CONTRAST, minimum / 2));
}

type Channels = [number, number, number];

function channels(hex: string): Channels {
  const c = parseHex(hex) ?? { r: 0, g: 0, b: 0 };
  return [c.r, c.g, c.b];
}

function hexOf([r, g, b]: Channels): string {
  return toHex({ r, g, b, a: 1 });
}

function ratioOf(fg: Channels, bgL: number): number {
  const l = luminance(hexOf(fg));
  return (Math.max(l, bgL) + 0.05) / (Math.min(l, bgL) + 0.05);
}

/** Darker by 10% steps until `ratio` is met or black is reached (xterm's `reduceLuminance`). */
function reduce(fg: Channels, bgL: number, ratio: number): Channels {
  let [r, g, b] = fg;
  while (ratioOf([r, g, b], bgL) < ratio && (r > 0 || g > 0 || b > 0)) {
    r -= Math.max(0, Math.ceil(r * 0.1));
    g -= Math.max(0, Math.ceil(g * 0.1));
    b -= Math.max(0, Math.ceil(b * 0.1));
  }
  return [r, g, b];
}

/** Lighter by 10% steps until `ratio` is met or white is reached (xterm's `increaseLuminance`). */
function increase(fg: Channels, bgL: number, ratio: number): Channels {
  let [r, g, b] = fg;
  while (ratioOf([r, g, b], bgL) < ratio && (r < 255 || g < 255 || b < 255)) {
    r = Math.min(255, r + Math.ceil((255 - r) * 0.1));
    g = Math.min(255, g + Math.ceil((255 - g) * 0.1));
    b = Math.min(255, b + Math.ceil((255 - b) * 0.1));
  }
  return [r, g, b];
}

/**
 * `fg` (`#rrggbb`, alpha ignored) made darker or lighter until it keeps `ratio` against `bg`, as
 * xterm does it: away from the background first, and the other way when black or white is not
 * enough. `fg` itself when it already does.
 */
export function ensureTextContrast(fg: string, bg: string, ratio: number): string {
  const bgL = luminance(hexOf(channels(bg)));
  const f = channels(fg);
  const fgL = luminance(hexOf(f));
  if (ratioOf(f, bgL) >= ratio) return hexOf(f);
  const [first, second] = fgL < bgL ? [reduce, increase] : [increase, reduce];
  const a = first(f, bgL, ratio);
  const aRatio = ratioOf(a, bgL);
  if (aRatio >= ratio) return hexOf(a);
  const b = second(f, bgL, ratio);
  return hexOf(aRatio > ratioOf(b, bgL) ? a : b);
}

/** `fg` at half strength over `bg`, opaque (xterm's `rgba.blend` of dim text). */
export function dimmed(fg: string, bg: string): string {
  const [fr, fg2, fb] = channels(fg);
  const [br, bg2, bb] = channels(bg);
  const half = (f: number, b: number) => b + Math.round((f - b) * DIM_ALPHA);
  return hexOf([half(fr, br), half(fg2, bg2), half(fb, bb)]);
}

/**
 * The colour text in `fg` is drawn in on `bg` while the terminal keeps `minimum` contrast:
 * normal text at `minimum`, dim text half-way to the background and then at `dimContrast`.
 * `null` with a minimum of 1: the colour is drawn as it is (dim text then by opacity).
 */
export function readableText(fg: string, bg: string, minimum: number, dim = false): string | null {
  if (minimum <= 1) return null;
  if (!dim) return ensureTextContrast(fg, bg, minimum);
  return ensureTextContrast(dimmed(fg, bg), bg, dimContrast(minimum));
}

/**
 * Text the app draws dimmer than the terminal's own, beside it (the cards' prompt chips, a
 * suggestion to complete the command): `fg` `share` of the way from `bg`, opaque, then made
 * readable at `minimum` contrast as the terminal draws text (nothing is enforced at 1).
 */
export function mutedText(fg: string, bg: string, minimum: number, share: number): string {
  const [fr, fg2, fb] = channels(fg);
  const [br, bg2, bb] = channels(bg);
  const part = (f: number, b: number) => b + Math.round((f - b) * share);
  const mixed = hexOf([part(fr, br), part(fg2, bg2), part(fb, bb)]);
  return minimum <= 1 ? mixed : ensureTextContrast(mixed, bg, minimum);
}

/** WCAG contrast of what `readableText` draws (for checks and tests). */
export function drawnContrast(fg: string, bg: string, minimum: number, dim = false): number {
  const drawn = readableText(fg, bg, minimum, dim) ?? (dim ? dimmed(fg, bg) : fg);
  return contrast(drawn, bg);
}
