// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { aspectRect, clampRect, editable, writableType } from './imageOps';

describe('image editing helpers', () => {
  it('knows which formats it reads and writes', () => {
    expect(writableType('/a/b.PNG')).toBe('image/png');
    expect(writableType('photo.jpeg')).toBe('image/jpeg');
    expect(writableType('x.webp')).toBe('image/webp');
    expect(writableType('anim.gif')).toBeNull();
    expect(editable('anim.gif')).toBe(true);
    expect(editable('logo.svg')).toBe(false);
    expect(editable('notes.md')).toBe(false);
  });

  it('keeps crop rectangles inside the image, in whole pixels', () => {
    expect(clampRect({ x: -5, y: 10.4, w: 50, h: 1000 }, 40, 30)).toEqual({
      x: 0,
      y: 10,
      w: 40,
      h: 20,
    });
    // Drawn right to left and upwards.
    expect(clampRect({ x: 30, y: 20, w: -10, h: -10 }, 40, 30)).toEqual({
      x: 20,
      y: 10,
      w: 10,
      h: 10,
    });
    expect(clampRect({ x: 5, y: 5, w: 0, h: 0 }, 40, 30)).toEqual({ x: 5, y: 5, w: 1, h: 1 });
  });

  it('centres the largest rectangle of an aspect ratio', () => {
    expect(aspectRect(400, 300, null)).toEqual({ x: 0, y: 0, w: 400, h: 300 });
    expect(aspectRect(400, 300, 1)).toEqual({ x: 50, y: 0, w: 300, h: 300 });
    expect(aspectRect(400, 300, 16 / 9)).toEqual({ x: 0, y: 37.5, w: 400, h: 225 });
  });
});
