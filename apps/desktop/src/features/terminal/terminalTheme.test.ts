// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { defaultTheme } from '@/features/appearance/builtins';
import { contrast } from '@/features/appearance/color';

import { paneLook } from './terminalTheme';
import { terminalBackdrop } from './themes';

describe('paneLook', () => {
  it("leaves the pane as it is for the theme's own scheme", () => {
    expect(paneLook(null, defaultTheme('dark'))).toBeNull();
    expect(paneLook(null, defaultTheme('light'))).toBeNull();
  });

  it('paints the pane in a scheme of its own, with readable header text', () => {
    for (const scheme of ['dark', 'light'] as const) {
      const app = defaultTheme(scheme);
      for (const id of ['ember', 'daylight', 'dracula']) {
        const look = paneLook(id, app);
        expect(look, `${scheme} ${id}`).not.toBeNull();
        if (!look) continue;
        expect(look.background).toBe(terminalBackdrop(id, app).toLowerCase());
        for (const colour of Object.values(look.vars)) {
          expect(contrast(colour, look.background)).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });
});
