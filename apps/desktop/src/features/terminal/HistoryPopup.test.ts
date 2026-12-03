// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { historyHeight, historyPlacement } from './HistoryPopup';

describe('history popup size', () => {
  it('is eight rows tall at most, and never more than 40% of the pane', () => {
    // Eight rows of 30 px with the header, the list's padding and the hint line.
    expect(historyHeight(2000)).toBe(8 * 30 + 69);
    expect(historyHeight(600)).toBe(240);
    // Three rows at least.
    expect(historyHeight(200)).toBe(3 * 30 + 69);
  });

  it('opens above a prompt at the bottom, no taller than its cap or the room there', () => {
    const pane = { width: 1000, height: 700 };
    const low = historyPlacement({ left: 10, top: 660, bottom: 680 }, pane);
    expect(low.above).toBe(true);
    expect(low.maxHeight).toBe(280);
    // A prompt near the top: below it, as tall as the room there allows.
    const high = historyPlacement({ left: 10, top: 20, bottom: 40 }, pane);
    expect(high.above).toBe(false);
    expect(high.maxHeight).toBe(280);
    const cramped = historyPlacement(
      { left: 10, top: 200, bottom: 220 },
      { width: 1000, height: 300 },
    );
    expect(cramped.maxHeight).toBe(3 * 30 + 69);
  });
});
