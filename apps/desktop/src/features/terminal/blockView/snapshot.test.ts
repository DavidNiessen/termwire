// SPDX-License-Identifier: GPL-3.0-or-later
import { Terminal } from '@xterm/xterm';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_BG,
  DEFAULT_FG,
  palette,
  plainText,
  resolveColour,
  snapshotLines,
  trimEnd,
} from './snapshot';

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
    const scheme = { palette: palette(THEME), foreground: '#dddddd', background: '#111111' };
    expect(resolveColour(1, scheme)).toBe('#aa0000');
    expect(resolveColour(9, scheme)).toBe('#ff5555');
    expect(resolveColour('#010203', scheme)).toBe('#010203');
    expect(resolveColour(DEFAULT_FG, scheme)).toBe('#dddddd');
    expect(resolveColour(DEFAULT_BG, scheme)).toBe('#111111');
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
