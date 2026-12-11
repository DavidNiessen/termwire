// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Small colour helpers for themes. Theme colours are always hex (`#rgb`, `#rrggbb` or
 * `#rrggbbaa`): easy to validate, to show in a colour input and to hand to xterm and Monaco.
 */

export interface Rgb {
  r: number;
  g: number;
  b: number;
  /** 0–1. */
  a: number;
}

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export function isHex(value: unknown): value is string {
  return typeof value === 'string' && HEX.test(value);
}

export function parseHex(hex: string): Rgb | null {
  if (!isHex(hex)) return null;
  let h = hex.slice(1);
  if (h.length <= 4) {
    h = h.replace(/./g, (c) => c + c);
  }
  const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
  return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) / 255 : 1 };
}

/** `#rrggbb` (or `#rrggbbaa` when not opaque), lower case. */
export function toHex({ r, g, b, a }: Rgb): string {
  const c = (v: number) =>
    Math.round(Math.min(255, Math.max(0, v)))
      .toString(16)
      .padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}${a < 1 ? c(a * 255) : ''}`;
}

/** The colour as `#rrggbb`, alpha dropped (for `<input type="color">`). */
export function opaqueHex(hex: string): string {
  const c = parseHex(hex);
  return c ? toHex({ ...c, a: 1 }) : '#000000';
}

/** "r g b" for `rgb(var(--x) / a)` style tokens. */
export function rgbTriplet(hex: string): string {
  const c = parseHex(hex) ?? { r: 0, g: 0, b: 0 };
  return `${String(c.r)} ${String(c.g)} ${String(c.b)}`;
}

/** The colour with alpha `a` (0–1). */
export function withAlpha(hex: string, a: number): string {
  const c = parseHex(hex);
  return c ? toHex({ ...c, a }) : hex;
}

/** `amount` (0–1) of the way from `a` to `b`, in sRGB. */
export function mix(a: string, b: string, amount: number): string {
  const x = parseHex(a);
  const y = parseHex(b);
  if (!x || !y) return a;
  const t = Math.min(1, Math.max(0, amount));
  return toHex({
    r: x.r + (y.r - x.r) * t,
    g: x.g + (y.g - x.g) * t,
    b: x.b + (y.b - x.b) * t,
    a: x.a + (y.a - x.a) * t,
  });
}

function channel(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance of an opaque colour. */
export function luminance(hex: string): number {
  const c = parseHex(hex);
  if (!c) return 0;
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
}

/**
 * The contrast text keeps over a background picture (WCAG AA): body text, secondary text and
 * links alike, since the lock screen and the window's frame set all of them straight on it.
 */
export const READABLE_CONTRAST = 4.5;

/** `[min, max]` WCAG luminance behind `text` for it to keep `ratio` (never past `bg`). */
function limitsFor(text: string, bg: string, ratio: number): [number, number] {
  const t = luminance(text);
  const b = luminance(bg);
  if (t >= b) return [0, Math.max(b, (t + 0.05) / ratio - 0.05)];
  return [Math.min(b, ratio * (t + 0.05) - 0.05), 1];
}

/**
 * How bright what lies behind the theme's text may get (WCAG luminance, `[min, max]`): dark
 * enough under light text, light enough under dark text, for each of `texts` (the body,
 * secondary and accent text colours) to keep 4.5:1. Never stricter than the background `bg`
 * itself.
 */
export function luminanceLimits(texts: readonly string[], bg: string): [number, number] {
  return texts.reduce<[number, number]>(
    ([lo, hi], text) => {
      const [a, b] = limitsFor(text, bg, READABLE_CONTRAST);
      return [Math.max(lo, a), Math.min(hi, b)];
    },
    [0, 1],
  );
}

/** `hex` made darker or lighter (toward black or white, same hue) to a luminance in `limits`. */
export function limitLuminance(hex: string, [min, max]: [number, number]): string {
  const c = parseHex(hex);
  if (!c) return hex;
  const l = luminance(hex);
  const lin = [c.r, c.g, c.b].map(channel);
  let out = lin;
  if (l > max) out = lin.map((v) => (v * max) / Math.max(l, 1e-4));
  else if (l < min) out = lin.map((v) => v + ((1 - v) * (min - l)) / Math.max(1 - l, 1e-4));
  else return hex;
  const encode = (v: number) => 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
  const [r = 0, g = 0, b = 0] = out.map(encode);
  return toHex({ r, g, b, a: c.a });
}

/**
 * WCAG contrast ratio of `fg` on `bg` (1–21). A translucent foreground is first laid over the
 * background.
 */
export function contrast(fg: string, bg: string): number {
  const f = parseHex(fg);
  const base = opaqueHex(bg);
  const over = f && f.a < 1 ? mix(base, toHex({ ...f, a: 1 }), f.a) : fg;
  const l1 = luminance(over);
  const l2 = luminance(base);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/** Whether the colour reads as light (so dark text goes on it). */
export function isLight(hex: string): boolean {
  return luminance(hex) > 0.4;
}

function toHsl({ r, g, b }: Rgb): [number, number, number] {
  const R = r / 255;
  const G = g / 255;
  const B = b / 255;
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === R) h = (G - B) / d + (G < B ? 6 : 0);
  else if (max === G) h = (B - R) / d + 2;
  else h = (R - G) / d + 4;
  return [h * 60, s, l];
}

function fromHsl(h: number, s: number, l: number): string {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return toHex({ r: f(0) * 255, g: f(8) * 255, b: f(4) * 255, a: 1 });
}

/** The colour's hue (0–360), saturation and lightness (0–1). */
export function hsl(hex: string): [number, number, number] {
  return toHsl(parseHex(hex) ?? { r: 0, g: 0, b: 0, a: 1 });
}

export { fromHsl as hslHex };

/** The colour with its hue turned by `deg`. */
export function rotateHue(hex: string, deg: number): string {
  const [h, s, l] = hsl(hex);
  return fromHsl((((h + deg) % 360) + 360) % 360, s, l);
}

/**
 * The colour made lighter or darker (keeping its hue) until it reaches `ratio` contrast on
 * `bg`, or as far as it can go.
 */
export function ensureContrast(fg: string, bg: string, ratio: number): string {
  if (contrast(fg, bg) >= ratio) return fg;
  const [h, s, l] = hsl(fg);
  const lighter = !isLight(bg);
  let best = fg;
  for (let i = 1; i <= 40; i++) {
    const next = fromHsl(h, s, lighter ? l + ((1 - l) * i) / 40 : l - (l * i) / 40);
    best = next;
    if (contrast(next, bg) >= ratio) return next;
  }
  return best;
}
