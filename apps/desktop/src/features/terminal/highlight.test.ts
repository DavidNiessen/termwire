// SPDX-License-Identifier: GPL-3.0-or-later
import { Terminal, type IDecorationOptions, type ITheme } from '@xterm/xterm';
import { describe, expect, it, vi } from 'vitest';

import { defaultTheme } from '@/features/appearance/builtins';

import {
  DEFAULT_RULES,
  compileRules,
  highlightKeywords,
  isValidPattern,
  lineMatches,
  recolourHighlights,
  resolveHighlightColour,
} from './highlight';
import { TERMINAL_THEMES, themeColors } from './themes';

/** The matches in the first row after `data` is written to a terminal. */
async function matchesOf(data: string, extra = compileRules([])) {
  const term = new Terminal({ cols: 80, rows: 5, allowProposedApi: true });
  await new Promise<void>((done) => term.write(data, done));
  const row = term.buffer.active.getLine(0);
  const text = (m: { x: number; width: number }) =>
    row?.translateToString(true, m.x, m.x + m.width);
  const out = lineMatches(term, 0, extra).map((m) => ({ text: text(m), color: m.color }));
  term.dispose();
  return out;
}

function hits(text: string): string[] {
  const out: string[] = [];
  for (const r of DEFAULT_RULES) {
    r.re.lastIndex = 0;
    for (const m of text.matchAll(r.re)) out.push(m[0]);
  }
  return out;
}

describe('output highlighting', () => {
  it('finds the usual suspects', () => {
    expect(hits('2026-11-27T10:00:01Z ERROR request 7f3a2c1 failed')).toEqual(
      expect.arrayContaining(['2026-11-27T10:00:01Z', 'ERROR', 'failed', '7f3a2c1']),
    );
    expect(hits('HTTP/1.1 503 Service Unavailable')).toContain('503');
    expect(hits('ether 02:42:ac:11:00:02 inet 172.17.0.2/16')).toEqual(
      expect.arrayContaining(['02:42:ac:11:00:02', '172.17.0.2/16']),
    );
    expect(hits('id 123e4567-e89b-12d3-a456-426614174000')).toContain(
      '123e4567-e89b-12d3-a456-426614174000',
    );
    // Plain numbers and words are not hashes.
    expect(hits('copied 12345678 bytes in deadbeef')).not.toContain('12345678');
  });

  it('compiles user rules and skips invalid ones', () => {
    const rules = compileRules([
      { pattern: 'prod-\\w+', color: '#ff0000', caseSensitive: false },
      { pattern: '(', color: '#ff0000', caseSensitive: false },
      { pattern: 'x*', color: '#ff0000', caseSensitive: false },
      { pattern: 'ok', color: 'red', caseSensitive: false },
    ]);
    expect(rules).toHaveLength(1);
    expect('PROD-db1'.match(rules[0]?.re ?? /$^/)).toBeTruthy();
    expect(isValidPattern('a+')).toBe(true);
    expect(isValidPattern('(')).toBe(false);
    expect(isValidPattern('')).toBe(false);
  });

  it('leaves text a program coloured itself as it is', async () => {
    // vite: the URL in cyan, its port in bold; an address in plain text is coloured.
    const found = await matchesOf(
      '\x1b[36mhttp://127.0.0.1:\x1b[1m4186\x1b[22m/\x1b[39m on 10.0.0.1 \x1b[1mERROR\x1b[0m',
    );
    expect(found.map((m) => m.text)).toEqual(['10.0.0.1', 'ERROR']);
  });

  it('colours where the text is, past wide characters', async () => {
    const found = await matchesOf('日本 🚀 ERROR 10.0.0.1');
    expect(found.map((m) => m.text).sort()).toEqual(['10.0.0.1', 'ERROR']);
  });

  it('colours text a program coloured with the user’s own rules', async () => {
    const own = compileRules([{ pattern: 'vite', color: '#123456', caseSensitive: false }]);
    const found = await matchesOf('\x1b[32mVITE\x1b[39m ready', own);
    expect(found).toEqual([{ text: 'VITE', color: '#123456' }]);
  });

  it('colours each kind in an ANSI colour of the scheme', async () => {
    const colours = async (data: string) =>
      Object.fromEntries((await matchesOf(data)).map((m) => [m.text ?? '', m.color]));
    expect(
      await colours('ERROR WARN INFO DEBUG HTTP/1.1 404 status=500 HTTP/2 200 status: 301'),
    ).toEqual({
      ERROR: 'red',
      WARN: 'yellow',
      INFO: 'green',
      DEBUG: 'brightBlack',
      '404': 'red',
      '500': 'red',
      '200': 'green',
      '301': 'green',
    });
    expect(await colours('2026-11-27T10:00:01Z 123e4567-e89b-12d3-a456-426614174000')).toEqual({
      '2026-11-27T10:00:01Z': 'magenta',
      '123e4567-e89b-12d3-a456-426614174000': 'cyan',
    });
    expect(await colours('ether 02:42:ac:11:00:02 inet 10.0.0.1')).toEqual({
      '02:42:ac:11:00:02': 'cyan',
      '10.0.0.1': 'blue',
    });
    expect(await colours('fe80:0:0:0:1:2:3:4 at 7f3a2c1')).toEqual({
      'fe80:0:0:0:1:2:3:4': 'blue',
      '7f3a2c1': 'brightMagenta',
    });
  });

  it('colours UUIDs and MAC addresses whole, not as hashes or IPv6 addresses', async () => {
    expect(await matchesOf('id 123e4567-e89b-12d3-a456-426614174000')).toEqual([
      { text: '123e4567-e89b-12d3-a456-426614174000', color: 'cyan' },
    ]);
    expect(await matchesOf('ether 02:42:ac:11:00:02')).toEqual([
      { text: '02:42:ac:11:00:02', color: 'cyan' },
    ]);
    // Each on its own still is one.
    expect(await matchesOf('commit 7f3a2c1 from fe80:0:0:0:1:2:3:4')).toEqual(
      expect.arrayContaining([
        { text: '7f3a2c1', color: 'brightMagenta' },
        { text: 'fe80:0:0:0:1:2:3:4', color: 'blue' },
      ]),
    );
  });

  it('has no fixed colours in the built-in rules', () => {
    for (const r of DEFAULT_RULES) expect(r.color).not.toMatch(/^#/);
  });
});

describe('highlight colours', () => {
  const dark = defaultTheme('dark');
  const light = defaultTheme('light');

  it('takes the colours of the colour scheme, light or dark', () => {
    for (const app of [dark, light]) {
      for (const th of TERMINAL_THEMES) {
        const scheme = themeColors(th.id, app);
        expect(resolveHighlightColour('red', scheme)).toBe(scheme.red?.slice(0, 7));
        expect(resolveHighlightColour('brightMagenta', scheme)).toBe(
          scheme.brightMagenta?.slice(0, 7),
        );
      }
    }
    // Pulse follows the app's mode: its own vivid palette in dark mode, Daylight's in light mode.
    expect(resolveHighlightColour('red', themeColors('pulse', dark))).toBe('#f75b6b');
    expect(resolveHighlightColour('red', themeColors('pulse', light))).toBe('#cc243d');
    expect(resolveHighlightColour('yellow', themeColors('gruvbox-light', light))).toBe('#d79921');
  });

  it('keeps explicit colours as they are', () => {
    const scheme = themeColors('dracula', dark);
    expect(resolveHighlightColour('#123456', scheme)).toBe('#123456');
  });

  it('draws a colour the scheme leaves out in xterm’s own, without transparency', () => {
    expect(resolveHighlightColour('red', {})).toBe('#cd3131');
    expect(resolveHighlightColour('brightBlack', {})).toBe('#666666');
    expect(resolveHighlightColour('cyan', { cyan: '#22d1e680' })).toBe('#22d1e6');
    expect(resolveHighlightColour('blue', { blue: 'not a colour' })).toBe('#2472c8');
  });
});

describe('highlighting in the terminal', () => {
  /** A terminal with `data` written, and the colour of each decoration registered. */
  async function terminalWith(data: string) {
    const term = new Terminal({ cols: 80, rows: 5, allowProposedApi: true });
    await new Promise<void>((done) => term.write(data, done));
    const registered: { x: number; color: string | undefined }[] = [];
    const register = term.registerDecoration.bind(term);
    const spy = vi.spyOn(term, 'registerDecoration').mockImplementation((o: IDecorationOptions) => {
      const deco = register(o);
      if (deco) {
        const entry = { x: o.x ?? 0, color: o.foregroundColor };
        registered.push(entry);
        deco.onDispose(() => registered.splice(registered.indexOf(entry), 1));
      }
      return deco;
    });
    /** The colours drawn now, by column. */
    const colours = () =>
      Object.fromEntries(registered.map((r) => [r.x, r.color])) as Record<number, string>;
    return { term, colours, registerDecoration: spy };
  }

  const pulse = themeColors('pulse', defaultTheme('dark'));
  const daylight = themeColors('daylight', defaultTheme('light'));

  it('draws the built-in rules in the scheme’s colours and the user’s in their own', async () => {
    const { term, colours } = await terminalWith('ERROR 10.0.0.1 prod-db\r\n');
    const rules = compileRules([{ pattern: 'prod-\\w+', color: '#123456', caseSensitive: false }]);
    highlightKeywords(term, { scheme: pulse, rules });
    expect(colours()).toEqual({ 0: pulse.red, 6: pulse.blue, 15: '#123456' });
    term.dispose();
  });

  it('keeps colours near the viewport only, and colours rows scrolled back to', async () => {
    const term = new Terminal({ cols: 80, rows: 5, allowProposedApi: true });
    const lines = Array.from({ length: 100 }, (_, i) => `line ${String(i)} ERROR\r\n`).join('');
    await new Promise<void>((done) => term.write(lines, done));
    /** The rows with a decoration. */
    const decorated = new Set<number>();
    const markers = vi.spyOn(term, 'registerMarker');
    const decorate = term.registerDecoration.bind(term);
    vi.spyOn(term, 'registerDecoration').mockImplementation((o: IDecorationOptions) => {
      const deco = decorate(o);
      if (deco) {
        const line = o.marker.line;
        decorated.add(line);
        deco.onDispose(() => decorated.delete(line));
      }
      return deco;
    });
    const rowsColoured = () => [...decorated].sort((a, b) => a - b);
    highlightKeywords(term, { scheme: pulse });
    // Rows 96–100 shown, the cursor on the last: the screen and two more above it.
    expect(rowsColoured()).toEqual(Array.from({ length: 14 }, (_, i) => 86 + i));
    // One marker a row, and one for each end of what was looked at.
    expect(markers).toHaveBeenCalledTimes(14 + 2);
    // Nothing new: nothing looked at again.
    markers.mockClear();
    highlightKeywords(term, { scheme: pulse });
    expect(markers).toHaveBeenCalledTimes(2);
    // Scrolled back to the top: coloured there, no longer at the bottom.
    term.scrollToTop();
    highlightKeywords(term, { scheme: pulse });
    expect(rowsColoured()).toEqual(Array.from({ length: 15 }, (_, i) => i));
    term.dispose();
  });

  it('recolours what it drew when the scheme changes', async () => {
    const { term, colours, registerDecoration } = await terminalWith('ERROR 10.0.0.1 prod-db\r\n');
    const rules = compileRules([{ pattern: 'prod-\\w+', color: '#123456', caseSensitive: false }]);
    highlightKeywords(term, { scheme: pulse, rules });
    recolourHighlights(term, daylight);
    expect(colours()).toEqual({ 0: daylight.red, 6: daylight.blue, 15: '#123456' });
    // And back, with nothing left over from before.
    recolourHighlights(term, pulse);
    expect(colours()).toEqual({ 0: pulse.red, 6: pulse.blue, 15: '#123456' });
    // Unchanged colours are not drawn again.
    registerDecoration.mockClear();
    recolourHighlights(term, { ...pulse } satisfies ITheme);
    expect(registerDecoration).not.toHaveBeenCalled();
    term.dispose();
  });
});
