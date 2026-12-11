// SPDX-License-Identifier: GPL-3.0-or-later
import { Terminal } from '@xterm/xterm';
import { describe, expect, it } from 'vitest';

import {
  CARD_WASH,
  cardColourScheme,
  DEFAULT_BG,
  DEFAULT_FG,
  palette,
  plainText,
  resolveColour,
  snapshotLines,
  textColour,
  textPalette,
  trimEnd,
  type ColourScheme,
} from './snapshot';
import { contrast, mix } from '@/features/appearance/color';

const write = (t: Terminal, d: string) =>
  new Promise<void>((resolve) => {
    t.write(d, resolve);
  });

const THEME = {
  red: '#aa0000',
  brightRed: '#ff5555',
  foreground: '#dddddd',
  background: '#111111',
};
const opts = (brightBold = false) => ({ brightBold });

describe('block snapshots', () => {
  it('keeps colours and attributes as runs', async () => {
    const t = new Terminal({ cols: 40, rows: 5, allowProposedApi: true });
    await write(t, 'ok \x1b[31;1mfail\x1b[0m \x1b[38;2;1;2;3mrgb\x1b[0m \x1b[7minv\x1b[0m');
    const [line] = snapshotLines(t.buffer.active, 0, 1, opts());
    expect(line?.runs).toEqual([
      { text: 'ok ', style: {} },
      { text: 'fail', style: { fg: 1, bold: true } },
      { text: ' ', style: {} },
      { text: 'rgb', style: { fg: '#010203' } },
      { text: ' ', style: {} },
      { text: 'inv', style: { fg: DEFAULT_BG, bg: DEFAULT_FG } },
    ]);
    // Bold in bright colours, as the terminal draws it with that setting.
    const [bright] = snapshotLines(t.buffer.active, 0, 1, opts(true));
    expect(bright?.runs[1]?.style.fg).toBe(9);
    t.dispose();
  });

  it('resolves colours against the theme when drawn', () => {
    const scheme = {
      palette: palette(THEME),
      foreground: '#dddddd',
      background: '#111111',
      minimumContrast: 1,
      behind: '#111111',
    };
    expect(resolveColour(1, scheme)).toBe('#aa0000');
    expect(resolveColour(9, scheme)).toBe('#ff5555');
    expect(resolveColour('#010203', scheme)).toBe('#010203');
    expect(resolveColour(DEFAULT_FG, scheme)).toBe('#dddddd');
    expect(resolveColour(DEFAULT_BG, scheme)).toBe('#111111');
  });

  it('draws text at the minimum contrast, as the terminal does', () => {
    const light = {
      palette: palette({ green: '#25a466', yellow: '#e5c07b', background: '#fafafa' }),
      foreground: '#383a42',
      background: '#fafafa',
      minimumContrast: 4.5,
      behind: '#fafafa',
    };
    const green = textColour({ fg: 2 }, light) ?? '';
    expect(contrast(green, '#fafafa')).toBeGreaterThanOrEqual(4.5);
    // Dim text is fainter, and still readable.
    const dim = textColour({ fg: 2, dim: true }, light) ?? '';
    expect(contrast(dim, '#fafafa')).toBeGreaterThanOrEqual(3);
    expect(contrast(dim, '#fafafa')).toBeLessThan(contrast(green, '#fafafa'));
    // Against the cell's own background: yellow on black needs no change.
    expect(textColour({ fg: 3, bg: '#000000' }, light)).toBe('#e5c07b');
    // The default foreground as it is: the card's own colour applies.
    expect(textColour({}, light)).toBeUndefined();
    expect(contrast(textPalette(light)[3] ?? '', '#fafafa')).toBeGreaterThanOrEqual(4.5);
  });

  it('draws the palette as it is at a minimum contrast of 1', () => {
    const asIs = {
      palette: palette(THEME),
      foreground: '#dddddd',
      background: '#111111',
      minimumContrast: 1,
      behind: '#111111',
    };
    expect(textColour({ fg: 1 }, asIs)).toBe('#aa0000');
    expect(textColour({ fg: 1, dim: true }, asIs)).toBe(
      'color-mix(in srgb, #aa0000 55%, transparent)',
    );
    expect(textColour({ dim: true }, asIs)).toBe(
      'color-mix(in srgb, currentColor 55%, transparent)',
    );
  });

  it('joins wrapped rows and drops trailing blanks', async () => {
    const t = new Terminal({ cols: 10, rows: 5, allowProposedApi: true });
    await write(t, 'abcdefghijKLM\r\nshort\r\n\r\n');
    const lines = trimEnd(snapshotLines(t.buffer.active, 0, 5, opts()));
    expect(plainText(lines)).toBe('abcdefghijKLM\nshort');
    t.dispose();
  });

  it('keeps wide characters whole', async () => {
    const t = new Terminal({ cols: 20, rows: 3, allowProposedApi: true });
    await write(t, '漢字 ok');
    expect(plainText(snapshotLines(t.buffer.active, 0, 1, opts()))).toBe('漢字 ok');
    t.dispose();
  });

  it('builds the 256-colour palette', () => {
    const p = palette(THEME);
    expect(p).toHaveLength(256);
    expect(p[1]).toBe('#aa0000');
    expect(p[16]).toBe('#000000');
    expect(p[231]).toBe('#ffffff');
    expect(p[255]).toBe('#eeeeee');
  });

  it('takes inline images along, covering the rows under them', async () => {
    const t = new Terminal({ cols: 20, rows: 6, allowProposedApi: true });
    await write(t, 'before\r\n\r\n\r\nafter');
    // An image over columns 2–4 of rows 1 and 2 (a new canvas per cell, as the addon does).
    const imageAt = (x: number, y: number) =>
      x >= 2 && x <= 4 && y >= 1 && y <= 2
        ? ({ toDataURL: () => 'data:image/png;base64,AA' } as unknown as HTMLCanvasElement)
        : undefined;
    const lines = trimEnd(snapshotLines(t.buffer.active, 0, 4, { ...opts(), imageAt }));
    expect(lines[1]?.images).toEqual([
      { src: 'data:image/png;base64,AA', col: 2, cols: 3, rows: 2 },
    ]);
    expect(lines[2]?.covered).toBe(true);
    expect(plainText(lines)).toBe('before\n\n\nafter');
  });
});

describe('card colours', () => {
  it('keep the minimum contrast on a selected failed card, the most washed one', () => {
    const scheme: ColourScheme = {
      palette: [
        '#2a2e36',
        '#c8323c',
        '#1c7d45',
        '#99650c',
        '#2a5fd0',
        '#7a45d6',
        '#0f7685',
        '#8b909a',
      ],
      foreground: '#2a2e36',
      background: '#fbfbfc',
      minimumContrast: 4.5,
      behind: '#fbfbfc',
    };
    const card = cardColourScheme(scheme);
    expect(card.background).toBe(scheme.background);
    const washed = mix(mix(scheme.behind, '#c8323c', CARD_WASH), scheme.foreground, CARD_WASH);
    for (const colour of textPalette(card)) {
      expect(contrast(colour, washed)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('leave a scheme with see-through colours as it is', () => {
    const scheme: ColourScheme = {
      palette: ['#000000', '#ff0000'],
      foreground: 'var(--text)',
      background: '#000000',
      minimumContrast: 4.5,
      behind: '#000000',
    };
    expect(cardColourScheme(scheme)).toBe(scheme);
  });
});
