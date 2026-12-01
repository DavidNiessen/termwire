// SPDX-License-Identifier: GPL-3.0-or-later
import { Terminal } from '@xterm/xterm';
import { afterEach, describe, expect, it } from 'vitest';

import { attachBlocks } from '../blocks';
import { attachBlockView, type Card, type ViewMode } from './controller';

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

function setup(rows = 8) {
  const t = new Terminal({ cols: 40, rows, allowProposedApi: true });
  term = t;
  const tracker = attachBlocks(t, {
    enabled: () => false,
    nonce: () => NONCE,
    colors: () => ({ ok: '#0f0', fail: '#f00', separator: '#888' }),
  });
  const cards: Card[] = [];
  const modes: ViewMode[] = [];
  let cleared = 0;
  const view = attachBlockView(t, {
    enabled: () => true,
    tracker,
    options: () => ({ brightBold: false }),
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
  /** The rows block rendering shows of the terminal. */
  const shown = () => {
    const buf = t.buffer.active;
    const { skip, rows } = view.window();
    const out: string[] = [];
    for (let y = skip; y < skip + rows; y++) {
      out.push((buf.getLine(buf.viewportY + y)?.translateToString(true) ?? '').trimEnd());
    }
    return out.join('\n');
  };
  const run = (cmd: string, out: string, code = 0) =>
    write(`${cmd}\r\n${E(cmd)}${C}${out}${D(code)}${A}$ ${B}`);
  const lastBlock = () => {
    const all = tracker.blocks();
    const b = all[all.length - 1];
    if (!b) throw new Error('no block');
    return b;
  };
  return { t, view, cards, modes, write, shown, run, lastBlock, cleared: () => cleared };
}

describe('block view', () => {
  it('turns the login text and finished commands into cards, showing only the prompt', async () => {
    const s = setup();
    await s.write(`Welcome\r\nLast login: today\r\n${A}$ ${B}`);
    expect(s.cards.map((c) => [c.kind, c.outputText])).toEqual([
      ['text', 'Welcome\nLast login: today'],
    ]);
    expect(s.shown()).toBe('$');
    expect(s.view.mode()).toBe('blocks');

    await s.run('ls', 'a.txt\r\nb.txt\r\n');
    await s.run('false', '', 1);
    expect(s.cards.slice(1).map((c) => [c.command, c.outputText, c.exit])).toEqual([
      ['ls', 'a.txt\nb.txt', 0],
      ['false', '', 1],
    ]);
    // The card keeps the prompt and the command as typed.
    expect(s.cards[1]?.prompt.map((l) => l.runs.map((r) => r.text).join(''))).toEqual(['$ ls']);
    expect(s.shown()).toBe('$');
    // The terminal itself is not changed: the rows are hidden, not removed.
    expect(s.t.buffer.active.getLine(0)?.translateToString(true)).toBe('Welcome');
  });

  it('shows a running command with its output, and all of the screen once it is full', async () => {
    const s = setup();
    await s.write(`${A}$ ${B}`);
    await s.run('ls', 'a\r\n');
    await s.write(`top\r\n${E('top')}${C}one\r\ntwo`);
    expect(s.shown()).toBe('$ top\none\ntwo');
    await s.write('\r\nthree\r\nfour\r\nfive\r\nsix\r\nseven\r\neight');
    expect(s.view.window()).toEqual({ skip: 0, rows: 8 });
    expect(s.view.firstLiveRow()).toBe(s.t.buffer.active.baseY - 1);
  });

  it('makes a card of the prompt for Enter on an empty line or a line given up', async () => {
    const s = setup();
    await s.write(`${A}$ ${B}`);
    await s.write(`\r\n${A}$ ${B}`);
    await s.write(`sleep 10^C\r\n${A}$ ${B}`);
    expect(
      s.cards.map((c) => [c.command, c.prompt.map((l) => l.runs.map((r) => r.text).join(''))]),
    ).toEqual([
      ['', ['$']],
      ['', ['$ sleep 10^C']],
    ]);
    expect(s.shown()).toBe('$');
  });

  it('makes a card of an empty line the shell still marks as a command', async () => {
    const s = setup();
    await s.write(`${A}PS> ${B}`);
    // PowerShell: Enter on an empty line still sends the command marks.
    await s.write(`\r\n${E('')}${C}${D(0)}${A}PS> ${B}`);
    expect(s.cards.map((c) => [c.command, c.outputText])).toEqual([['', '']]);
    expect(s.shown()).toBe('PS>');
  });

  it('keeps output longer than the screen whole', async () => {
    const s = setup();
    await s.write(`${A}$ ${B}`);
    const lines = Array.from({ length: 30 }, (_, i) => `line ${String(i)}`);
    await s.run('seq', `${lines.join('\r\n')}\r\n`);
    expect(s.cards[0]?.outputText).toBe(lines.join('\n'));
    expect(s.shown()).toBe('$');
  });

  it('clears the cards when a program clears the scrollback', async () => {
    const s = setup();
    await s.write(`${A}$ ${B}`);
    await s.run('ls', 'a\r\n');
    expect(s.cards).toHaveLength(1);
    await s.run('clear', '\x1b[H\x1b[2J\x1b[3J');
    expect(s.cleared()).toBe(1);
    expect(s.cards).toEqual([]);
    await s.run('echo hi', 'hi\r\n');
    expect(s.cards.map((c) => c.command)).toEqual(['echo hi']);
  });

  it('shows the prompt after clear and Ctrl+L, which draw it on the top row', async () => {
    const s = setup(24);
    await s.write(`${A}$ ${B}`);
    await s.run('ls', 'a\r\nb\r\n');
    await s.run('ls', 'a\r\nb\r\n');
    await s.run('clear', '\x1b[H\x1b[2J\x1b[3J');
    expect(s.shown()).toBe('$');
    await s.run('echo hi', 'hi\r\n');
    expect(s.cards.map((c) => c.command)).toEqual(['echo hi']);
    expect(s.shown()).toBe('$');
    // Ctrl+L at the prompt (bash): the screen is erased and the prompt drawn again on top.
    await s.run('ls', 'a\r\n');
    await s.write(`\x1b[H\x1b[2J${A}$ ${B}`);
    expect(s.shown()).toBe('$');
    expect(s.cards.map((c) => c.command)).toEqual(['echo hi', 'ls']);
  });

  it('shows the prompt after a clear that ConPTY redraws in place', async () => {
    const s = setup(24);
    await s.write(`${A}PS> ${B}`);
    await s.run('dir', 'a\r\nb\r\n');
    await s.run('dir', 'a\r\nb\r\n');
    // Clear-Host through ConPTY: the cursor goes home and the rows are blanked one by one.
    const blank = Array.from({ length: 24 }, (_, i) => `\x1b[${String(i + 1)};1H\x1b[K`).join('');
    await s.write(`cls\r\n${E('cls')}${C}${blank}\x1b[H${D(0)}`);
    s.view.finished(s.lastBlock());
    await s.write(`${A}PS> ${B}`);
    expect(s.shown()).toBe('PS>');
    // cls clears the cards too, as clear does.
    expect(s.cards).toEqual([]);
    await s.run('echo hi', 'hi\r\n');
    expect(s.cards.at(-1)?.command).toBe('echo hi');
    expect(s.shown()).toBe('$');
    // Commands drawn over the rows where `cls` was typed come out whole.
    for (let i = 0; i < 5; i++) await s.run(`echo ${String(i)}`, `${String(i)}\r\n`);
    expect(s.cards.slice(-6).map((c) => [c.command, c.outputText])).toEqual([
      ['echo hi', 'hi'],
      ['echo 0', '0'],
      ['echo 1', '1'],
      ['echo 2', '2'],
      ['echo 3', '3'],
      ['echo 4', '4'],
    ]);
  });

  it('closes off a session that ended, before the next one logs in', async () => {
    const s = setup(24);
    await s.write(`${A}$ ${B}`);
    await s.write(`exit\r\n${E('exit')}${C}logout\r\n${D(0)}`);
    await s.write('\r\nSession closed\r\n');
    s.view.sessionEnded();
    expect(s.shown()).toBe('');
    await s.write(`Welcome back\r\n${A}$ ${B}`);
    expect(s.cards.map((c) => [c.command, c.outputText])).toEqual([
      ['exit', 'logout\n\nSession closed'],
      ['', 'Welcome back'],
    ]);
    expect(s.shown()).toBe('$');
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
