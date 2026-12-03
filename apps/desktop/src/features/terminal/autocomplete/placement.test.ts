// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { placePopup, popupHeight } from './placement';

const ROW = 18;
const cursorAt = (top: number, left = 120) => ({ left, top, bottom: top + ROW });
const pane = { width: 1000, height: 720 };
const height = popupHeight(8, false);

describe('placing the suggestion list', () => {
  it('opens below a prompt near the top of an empty pane', () => {
    // The reported case: a prompt about a third of the way down a 760 px window.
    const p = placePopup({ cursor: cursorAt(214), pane, height });
    expect(p.above).toBe(false);
    expect(p.top).toBe(214 + ROW);
    expect(p.maxHeight).toBeGreaterThanOrEqual(height);
  });

  it('opens below whenever it fits there, even with more room above', () => {
    const p = placePopup({ cursor: cursorAt(360), pane, height });
    expect(p.above).toBe(false);
  });

  it('opens above a prompt at the bottom of the pane', () => {
    const p = placePopup({ cursor: cursorAt(pane.height - ROW - 4), pane, height });
    expect(p.above).toBe(true);
    // Its bottom edge is the cursor line's top edge.
    expect(p.top).toBe(pane.height - ROW - 4);
    expect(p.maxHeight).toBeGreaterThanOrEqual(height);
  });

  it('stays on the side with more room when it fits on neither, and fits in it', () => {
    const short = { width: 600, height: 240 };
    const nearTop = placePopup({ cursor: cursorAt(60), pane: short, height });
    expect(nearTop.above).toBe(false);
    expect(nearTop.top + nearTop.maxHeight).toBeLessThanOrEqual(short.height);
    const nearBottom = placePopup({ cursor: cursorAt(170), pane: short, height });
    expect(nearBottom.above).toBe(true);
    expect(nearBottom.top - nearBottom.maxHeight).toBeGreaterThanOrEqual(0);
  });

  it('keeps it inside the pane horizontally', () => {
    const p = placePopup({ cursor: cursorAt(100, 900), pane, height });
    expect(p.left + 448).toBeLessThanOrEqual(pane.width);
    const narrow = placePopup({
      cursor: cursorAt(100, 250),
      pane: { width: 300, height: 720 },
      height,
    });
    expect(narrow.left).toBeGreaterThanOrEqual(0);
    // The popup is then the pane's width less 1rem.
    expect(narrow.left + 300 - 16).toBeLessThanOrEqual(300);
    expect(narrow.left).toBeLessThan(250);
  });

  it('counts the details footer in the height', () => {
    expect(popupHeight(8, true)).toBeGreaterThan(popupHeight(8, false));
    expect(popupHeight(3, false)).toBeLessThan(popupHeight(8, false));
  });
});
