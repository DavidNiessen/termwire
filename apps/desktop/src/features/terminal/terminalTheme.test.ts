// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { defaultTheme } from '@/features/appearance/builtins';
import { contrast } from '@/features/appearance/color';

import { paneLook, terminalPane } from './terminalTheme';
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
        expect(look?.kind, `${scheme} ${id}`).toBe('own');
        if (look?.kind !== 'own') continue;
        expect(look.background).toBe(terminalBackdrop(id, app).toLowerCase());
        for (const colour of Object.values(look.vars)) {
          expect(contrast(colour, look.background)).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('leaves the pane clear for text on a transparent backdrop, and only then', () => {
    for (const scheme of ['dark', 'light'] as const) {
      const base = defaultTheme(scheme);
      const app = (backdrop: 'transparent' | 'tinted' | 'solid') => ({
        ...base,
        terminal: { ...base.terminal, backdrop },
      });
      expect(paneLook(null, app('transparent'))).toEqual({ kind: 'clear' });
      // A tinted backdrop is a shade over the pane, a solid one the pane's own colour.
      expect(paneLook(null, app('tinted'))).toBeNull();
      expect(paneLook(null, app('solid'))).toBeNull();
      // A scheme chosen over the theme's own is drawn on its own background.
      expect(paneLook('dracula', app('transparent'))?.kind).toBe('own');
    }
  });
});

describe('terminalPane', () => {
  it('draws a panel, a pane in the scheme’s background, or nothing but the shape', () => {
    expect(terminalPane(null).className).toContain('bg-surface-1');
    expect(terminalPane(null).className).toContain('glass');
    const own = terminalPane({
      kind: 'own',
      background: '#330000',
      vars: { '--text': '#ffffff', '--text-muted': '#dddddd', '--text-subtle': '#bbbbbb' },
    });
    expect(own.style).toEqual({ background: '#330000' });
    expect(own.className).not.toContain('glass');
    const clear = terminalPane({ kind: 'clear' });
    expect(clear.style).toBeUndefined();
    expect(clear.className).toContain('rounded-pane');
    expect(clear.className).not.toMatch(/bg-|glass/);
  });
});
