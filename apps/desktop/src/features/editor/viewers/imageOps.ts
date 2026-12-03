// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Pixel operations of the image editor on canvases: rotate, flip, crop and resize, and
 * encoding to PNG, JPEG or WebP. Every operation returns a new canvas (the old one stays in
 * the undo history).
 */

export type Canvas = HTMLCanvasElement;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Image types the editor can write, by file extension. */
const WRITABLE: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jfif: 'image/jpeg',
  webp: 'image/webp',
};

/** MIME types to decode a file with, by extension (the browser sniffs most of them anyway). */
const READABLE: Record<string, string> = {
  ...WRITABLE,
  gif: 'image/gif',
  bmp: 'image/bmp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  apng: 'image/apng',
};

function ext(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? '';
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
}

/** The MIME type the editor writes for `path`, or `null` if it cannot write that format. */
export function writableType(path: string): string | null {
  return WRITABLE[ext(path)] ?? null;
}

/** Whether the editor can open `path` (raster formats the system decodes; not SVG). */
export function editable(path: string): boolean {
  return ext(path) in READABLE;
}

export function newCanvas(w: number, h: number): Canvas {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function ctx(c: Canvas): CanvasRenderingContext2D {
  const x = c.getContext('2d');
  if (!x) throw new Error('no 2D canvas');
  x.imageSmoothingQuality = 'high';
  return x;
}

/** Decodes image file bytes into a canvas. */
export async function decode(bytes: Uint8Array, path: string): Promise<Canvas> {
  const blob = new Blob([bytes as BlobPart], { type: READABLE[ext(path)] ?? '' });
  const bitmap = await createImageBitmap(blob);
  const c = newCanvas(bitmap.width, bitmap.height);
  ctx(c).drawImage(bitmap, 0, 0);
  bitmap.close();
  return c;
}

/** Rotated by 90° clockwise (`1`) or counter-clockwise (`-1`). */
export function rotate(src: Canvas, dir: 1 | -1): Canvas {
  const c = newCanvas(src.height, src.width);
  const x = ctx(c);
  x.translate(c.width / 2, c.height / 2);
  x.rotate((dir * Math.PI) / 2);
  x.drawImage(src, -src.width / 2, -src.height / 2);
  return c;
}

/** Mirrored left-right (`horizontal`) or top-bottom. */
export function flip(src: Canvas, horizontal: boolean): Canvas {
  const c = newCanvas(src.width, src.height);
  const x = ctx(c);
  if (horizontal) {
    x.translate(c.width, 0);
    x.scale(-1, 1);
  } else {
    x.translate(0, c.height);
    x.scale(1, -1);
  }
  x.drawImage(src, 0, 0);
  return c;
}

/** `r` clamped to the image and rounded to whole pixels (at least 1 × 1). */
export function clampRect(r: Rect, w: number, h: number): Rect {
  const x = Math.max(0, Math.min(w - 1, Math.round(Math.min(r.x, r.x + r.w))));
  const y = Math.max(0, Math.min(h - 1, Math.round(Math.min(r.y, r.y + r.h))));
  const right = Math.max(x + 1, Math.min(w, Math.round(Math.max(r.x, r.x + r.w))));
  const bottom = Math.max(y + 1, Math.min(h, Math.round(Math.max(r.y, r.y + r.h))));
  return { x, y, w: right - x, h: bottom - y };
}

export function crop(src: Canvas, r: Rect): Canvas {
  const { x, y, w, h } = clampRect(r, src.width, src.height);
  const c = newCanvas(w, h);
  ctx(c).drawImage(src, x, y, w, h, 0, 0, w, h);
  return c;
}

/** Scaled to `w` × `h`; large reductions go in halving steps, which keeps detail smooth. */
export function resize(src: Canvas, w: number, h: number): Canvas {
  const tw = Math.max(1, Math.round(w));
  const th = Math.max(1, Math.round(h));
  let cur = src;
  while (cur.width / 2 >= tw && cur.height / 2 >= th) {
    const half = newCanvas(cur.width / 2, cur.height / 2);
    ctx(half).drawImage(cur, 0, 0, half.width, half.height);
    cur = half;
  }
  const c = newCanvas(tw, th);
  ctx(c).drawImage(cur, 0, 0, tw, th);
  return c;
}

/**
 * The largest rectangle of aspect `ratio` (width / height) centred in a `w` × `h` image, or
 * the whole image when `ratio` is `null`.
 */
export function aspectRect(w: number, h: number, ratio: number | null): Rect {
  if (!ratio) return { x: 0, y: 0, w, h };
  let cw = w;
  let ch = w / ratio;
  if (ch > h) {
    ch = h;
    cw = h * ratio;
  }
  return { x: (w - cw) / 2, y: (h - ch) / 2, w: cw, h: ch };
}

/** Thrown when the system cannot write the requested image format. */
export class FormatError extends Error {}

/** Encodes `src` as `type` (`quality` for JPEG and WebP, 0–1). JPEG gets a white background. */
export async function encode(src: Canvas, type: string, quality = 0.92): Promise<Uint8Array> {
  let c = src;
  if (type === 'image/jpeg') {
    c = newCanvas(src.width, src.height);
    const x = ctx(c);
    x.fillStyle = '#ffffff';
    x.fillRect(0, 0, c.width, c.height);
    x.drawImage(src, 0, 0);
  }
  const blob = await new Promise<Blob | null>((resolve) => {
    c.toBlob(resolve, type, quality);
  });
  // Browsers fall back to PNG for types they cannot write (WebP in older WebKit).
  if (blob?.type !== type) throw new FormatError(type);
  return new Uint8Array(await blob.arrayBuffer());
}
