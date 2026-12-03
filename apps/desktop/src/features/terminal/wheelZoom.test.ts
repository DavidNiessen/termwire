// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { isZoomWheel, WheelZoom } from './wheelZoom';

const mods = { ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };
const px = (deltaY: number) => ({ deltaY, deltaMode: 0 });

describe('zooming with the wheel', () => {
  it('zooms with Ctrl (and ⌘ on macOS), not with other modifiers', () => {
    const wheel = { deltaY: -100, deltaMode: 0 };
    expect(isZoomWheel({ ...wheel, ...mods }, false)).toBe(false);
    expect(isZoomWheel({ ...wheel, ...mods, ctrlKey: true }, false)).toBe(true);
    expect(isZoomWheel({ ...wheel, ...mods, metaKey: true }, false)).toBe(false);
    expect(isZoomWheel({ ...wheel, ...mods, ctrlKey: true, shiftKey: true }, false)).toBe(false);
    // A trackpad pinch on macOS comes with Ctrl.
    expect(isZoomWheel({ ...wheel, ...mods, metaKey: true }, true)).toBe(true);
    expect(isZoomWheel({ ...wheel, ...mods, ctrlKey: true }, true)).toBe(true);
  });

  it('takes one notch as one step, up bigger and down smaller', () => {
    const z = new WheelZoom();
    expect(z.step(px(-100), 0)).toBe(1);
    expect(z.step(px(-100), 120)).toBe(1);
    expect(z.step(px(-120), 240)).toBe(1);
    expect(z.step(px(100), 1000)).toBe(-1);
    // A notch in lines (Firefox-style deltaMode 1).
    expect(z.step({ deltaY: 3, deltaMode: 1 }, 2000)).toBe(-1);
  });

  it('takes a notch a high-resolution wheel sends as a few events as one step', () => {
    const z = new WheelZoom();
    expect(z.step(px(-33), 0)).toBe(1);
    expect(z.step(px(-33), 8)).toBe(0);
    expect(z.step(px(-34), 16)).toBe(0);
    // The next notch.
    expect(z.step(px(-33), 150)).toBe(0);
    expect(z.step(px(-33), 158)).toBe(1);
    expect(z.step(px(-34), 166)).toBe(0);
  });

  it('adds up the small events of a pinch', () => {
    const z = new WheelZoom();
    let steps = 0;
    for (let i = 0; i < 30; i++) steps += z.step(px(-5), i * 16);
    // 150 px over half a second: the first event, then one per 50 px.
    expect(steps).toBe(3);
    // Pinching back the other way starts over.
    expect(z.step(px(10), 540)).toBe(0);
    expect(z.step(px(45), 560)).toBe(-1);
  });
});
