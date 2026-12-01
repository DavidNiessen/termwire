// SPDX-License-Identifier: GPL-3.0-or-later
import { Terminal } from '@xterm/xterm';
import { afterEach, describe, expect, it } from 'vitest';

import { attachBlocks } from '../blocks';
import { attachBlockView, type Card, type TrimStrategy, type ViewMode } from './controller';
import { palette } from './snapshot';

const NONCE = 'abcdefghijklmnop0123';
const A = '\x1b]133;A\x07';
const B = '\x1b]133;B\x07';
const C = '\x1b]133;C\x07';
const D = (code: number) => `\x1b]133;D;${String(code)}\x07`;
const E = (cmd: string) => `\x1b]633;E;${cmd};${NONCE}\x07`;

let term: Terminal | null = null;
afterEach(() => {
  term?.dispose();
  term = null;
});

function setup(strategy: TrimStrategy = 'local') {
  const t = new Terminal({ cols: 40, rows: 8, allowProposedApi: true });
  term = t;
  const tracker = attachBlocks(t, {
    enabled: () => false,
    nonce: () => NONCE,
    colors: () => ({ ok: '#0f0', fail: '#f00', separator: '#888' }),
  });
  const cards: Card[] = [];
  const modes: ViewMode[] = [];
  const sent: string[] = [];
  let cleared = 0;
  const view = attachBlockView(t, {
    enabled: () => true,
    tracker,
    strategy: () => strategy,
    options: () => ({
      palette: palette({}),
      foreground: '#ddd',
      background: '#111',
      brightBold: false,
    }),
    send: (d) => sent.push(d),
    idleAtPrompt: () => true,
    onCards: (c) => cards.push(...c),
    onClear: () => {
      cleared++;
      cards.length = 0;
    },
    onMode: (m) => modes.push(m),
    onChange: () => undefined,
  });
  const write = (d: string) =>
    new Promise<void>((resolve) => {
      t.write(d, resolve);
    });
  // The trim writes to the terminal itself; let that settle too.
  const settle = () => write('');
  const screen = () => {
    const buf = t.buffer.active;
    const rows: string[] = [];
    for (let y = 0; y < buf.length; y++)
      rows.push((buf.getLine(y)?.translateToString(true) ?? '').trimEnd());
    while (rows.length > 0 && !rows[rows.length - 1]?.trim()) rows.pop();
    return rows.join('\n');
  };
  const run = async (cmd: string, out: string, code = 0) => {
    await write(`${cmd}\r\n${E(cmd)}${C}${out}${D(code)}${A}$ ${B}`);
    await settle();
  };
  return { t, view, cards, modes, sent, write, settle, screen, run, cleared: () => cleared };
}

describe('block view', () => {
  it('turns the login text and finished commands into cards, leaving the prompt', async () => {
    const s = setup();
    await s.write(`Welcome\r\nLast login: today\r\n${A}$ ${B}`);
    await s.settle();
    expect(s.cards.map((c) => [c.kind, c.outputText])).toEqual([
      ['text', 'Welcome\nLast login: today'],
    ]);
    expect(s.screen()).toBe('$');
    expect(s.view.mode()).toBe('blocks');

    await s.run('ls', 'a.txt\r\nb.txt\r\n');
    await s.run('false', '', 1);
    expect(s.cards.slice(1).map((c) => [c.command, c.outputText, c.exit])).toEqual([
      ['ls', 'a.txt\nb.txt', 0],
      ['false', '', 1],
    ]);
    // The card keeps the prompt and the command as typed.
    expect(s.cards[1]?.prompt.map((l) => l.runs.map((r) => r.text).join(''))).toEqual(['$ ls']);
    // Only the new prompt is left in the terminal, on its top row.
    expect(s.screen()).toBe('$');
    expect(s.t.buffer.active.cursorY).toBe(0);
    expect(s.view.usedRows()).toBe(1);
  });

  it('makes no card for Enter on an empty line', async () => {
    const s = setup();
    await s.write(`${A}$ ${B}`);
    await s.write(`\r\n${A}$ ${B}`);
    await s.settle();
    expect(s.cards).toEqual([]);
  });

  it('keeps output longer than the screen whole', async () => {
    const s = setup();
    await s.write(`${A}$ ${B}`);
    const lines = Array.from({ length: 30 }, (_, i) => `line ${String(i)}`);
    await s.run('seq', `${lines.join('\r\n')}\r\n`);
    expect(s.cards[0]?.outputText).toBe(lines.join('\n'));
    expect(s.screen()).toBe('$');
  });

  it('clears the cards when a program clears the scrollback', async () => {
    const s = setup();
    await s.write(`${A}$ ${B}`);
    await s.run('ls', 'a\r\n');
    expect(s.cards).toHaveLength(1);
    await s.run('clear', '\x1b[H\x1b[2J\x1b[3J');
    expect(s.cleared()).toBe(1);
    expect(s.cards).toEqual([]);
  });

  it('asks the shell to clear behind ConPTY, without treating that as a program clear', async () => {
    const s = setup('shell');
    await s.write(`${A}PS> ${B}`);
    await s.run('dir', 'x\r\n');
    expect(s.sent).toEqual(['\x0c']);
    expect(s.cards.map((c) => c.command)).toEqual(['dir']);
    // A prompt drawn again in place (before the clear) captures nothing twice.
    await s.write(`\r${A}PS> ${B}`);
    await s.settle();
    expect(s.sent).toEqual(['\x0c']);
    expect(s.cards).toHaveLength(1);
    // PSReadLine answers Ctrl+L by clearing and drawing the prompt again.
    await s.write(`\x1b[H\x1b[2J\x1b[3J${A}PS> ${B}`);
    expect(s.cleared()).toBe(0);
  });

  it('switches to full screen for the alternate screen and back', async () => {
    const s = setup();
    await s.write(`${A}$ ${B}`);
    await s.write('\x1b[?1049h');
    expect(s.view.mode()).toBe('fullscreen');
    await s.write('\x1b[?1049l');
    expect(s.view.mode()).toBe('blocks');
    expect(s.modes).toEqual(['blocks', 'fullscreen', 'blocks']);
  });
});
