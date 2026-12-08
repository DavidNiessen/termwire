// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { edgeMask, scrollEdges } from './edgeFade';

const strip = (scrollWidth: number, clientWidth: number, scrollLeft: number) =>
  ({ scrollWidth, clientWidth, scrollLeft }) as HTMLElement;

describe('edge fades', () => {
  it('knows which ends have more', () => {
    expect(scrollEdges(strip(200, 200, 0))).toEqual({ start: false, end: false });
    expect(scrollEdges(strip(300, 200, 0))).toEqual({ start: false, end: true });
    expect(scrollEdges(strip(300, 200, 50))).toEqual({ start: true, end: true });
    expect(scrollEdges(strip(300, 200, 100))).toEqual({ start: true, end: false });
    // Right to left.
    expect(scrollEdges(strip(300, 200, -100))).toEqual({ start: true, end: false });
  });

  it('fades only the ends with more', () => {
    expect(edgeMask({ start: false, end: false }, 20, 'ltr')).toBeUndefined();
    expect(edgeMask({ start: false, end: true }, 20, 'ltr')?.maskImage).toBe(
      'linear-gradient(to right, #000, #000 20px, #000 calc(100% - 20px), transparent)',
    );
    expect(edgeMask({ start: true, end: false }, 16, 'rtl')?.maskImage).toBe(
      'linear-gradient(to left, transparent, #000 16px, #000 calc(100% - 16px), #000)',
    );
  });
});
