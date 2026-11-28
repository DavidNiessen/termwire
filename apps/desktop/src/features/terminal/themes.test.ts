// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { TERMINAL_THEMES, themeColors } from './themes';

describe('terminal theme colours', () => {
  it('draws the scrollbar in the text colour and no ruler edge', () => {
    for (const scheme of ['dark', 'light'] as const) {
      for (const th of TERMINAL_THEMES) {
        const c = themeColors(th.id, scheme, 'iris');
        const fg = (c.foreground ?? '').slice(0, 7);
        expect(c.scrollbarSliderBackground?.startsWith(fg)).toBe(true);
        expect(c.scrollbarSliderHoverBackground?.startsWith(fg)).toBe(true);
        expect(c.scrollbarSliderActiveBackground?.startsWith(fg)).toBe(true);
        // xterm's default is a white line down the left edge of the overview ruler.
        expect(c.overviewRulerBorder).toBe('#00000000');
      }
    }
    // Light Pulse: a dark slider, not xterm's white one.
    expect(themeColors('pulse', 'light', 'iris').scrollbarSliderBackground).toMatch(
      /^#[0-5][0-9a-f]{5}33$/i,
    );
  });
});
