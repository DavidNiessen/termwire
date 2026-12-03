// SPDX-License-Identifier: GPL-3.0-or-later
import { Terminal } from '@xterm/xterm';
import { afterEach, describe, expect, it } from 'vitest';

import { ConPtyScreen } from '@/lib/ipc/mockConpty';

import { attachBlocks } from '../blocks';
import {
  answeredAt,
  attachBlockView,
  mayDrawBelow,
  PROMPT_REDRAW_KEY,
  REDRAW_KEY,
  type Card,
  type ViewMode,
} from './controller';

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

function setup(
  rows = 8,
  extra: {
    typedAt?: () => number;
    redraws?: string[];
    /** A local terminal on Windows: through ConPTY, which paints the screen again on a resize. */
    conpty?: boolean;
    moved?: number[];
    /** The last row of the command being typed (see `BlockViewDeps.inputEnd`). */
    inputEnd?: () => number | null;
  } = {},
) {
  const t = new Terminal({
    cols: 40,
    rows,
    allowProposedApi: true,
    ...(extra.conpty ? { windowsPty: { backend: 'conpty' as const, buildNumber: 22631 } } : {}),
  });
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
    typedAt: extra.typedAt ?? (() => 0),
    redraw: (key) => {
      extra.redraws?.push(key);
      return true;
    },
    repaints: () => Boolean(extra.conpty),
    onPromptMoved: (_, input) => extra.moved?.push(input),
    inputEnd: extra.inputEnd,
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

  it('shows the empty lines of the command under the cursor gone up', async () => {
    let end: number | null = null;
    const s = setup(8, { inputEnd: () => end });
    await s.write(`${A}$ ${B}echo a\r\nb\r\n\r\n`);
    end = 3;
    expect(s.shown()).toBe('$ echo a\nb\n\n');
    // The cursor back on the first line: the lines under it still show.
    await s.write('\x1b[3A');
    expect(s.shown()).toBe('$ echo a\nb\n\n');
    // Without knowing where the command ends, only down to the cursor or what is written.
    end = null;
    expect(s.shown()).toBe('$ echo a\nb');
  });

  it('shows a running command with its output, and all of the screen once it is full', async () => {
    const s = setup();
    await s.write(`${A}$ ${B}`);
    await s.run('ls', 'a\r\n');
    await s.write(`top\r\n${E('top')}${C}one\r\ntwo`);
    // Just started, it shows its command line only: a quick command goes straight to a card.
    expect(s.shown()).toBe('$ top');
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(s.shown()).toBe('$ top\none\ntwo');
    await s.write('\r\nthree\r\nfour\r\nfive\r\nsix\r\nseven\r\neight');
    expect(s.view.window()).toEqual({ skip: 0, rows: 8 });
    expect(s.view.firstLiveRow()).toBe(s.t.buffer.active.baseY - 1);
  });

  it('keeps the prompt as it was for a moment after Enter, the output not under it', async () => {
    const s = setup(4);
    await s.write(`${A}$ ${B}`);
    await s.run('ls', 'a\r\n');
    await s.write('docker ps');
    s.t.input('\r');
    await s.write(`\r\n${E('docker ps')}${C}error one`);
    expect(s.shown()).toBe('$ docker ps');
    // Its chips too (the prompt as it was).
    expect(s.view.starting()?.command).toBe('docker ps');
    // Scrolled out of the terminal's view by more of it: shown as it was instead.
    await s.write('\r\nerror two\r\nerror three\r\n');
    expect(s.view.held()?.map((l) => l.runs.map((r) => r.text).join(''))).toEqual(['$ docker ps']);
    expect(s.view.runningOutOfView()).toBeNull();
    // It finishes: its block, and the next prompt, with no frame of the output first.
    await s.write(`${D(1)}${A}$ ${B}`);
    expect(s.cards.at(-1)?.outputText).toBe('error one\nerror two\nerror three');
    expect(s.view.held()).toBeNull();
    expect(s.view.starting()).toBeNull();
    expect(s.shown()).toBe('$');

    // A command that keeps running shows once the moment is over.
    await s.write('top');
    s.t.input('\r');
    await s.write(`\r\n${E('top')}${C}one`);
    expect(s.shown()).toBe('$ top');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(s.shown()).toBe('$ top\none');
    expect(s.view.starting()).toBeNull();
  });

  it('hides the caret from Enter until the next prompt, and on the line a command waits on', async () => {
    const s = setup();
    await s.write(`${A}$ ${B}`);
    await s.write('sleep 1');
    expect(s.view.caretHidden()).toBe(false);
    // Enter: the shell's line break moves the cursor down a row, not the caret shown.
    s.t.input('\r');
    expect(s.view.caretHidden()).toBe(true);
    await s.write(`\r\n${E('sleep 1')}${C}`);
    expect(s.view.caretHidden()).toBe(true);
    expect(s.shown()).toBe('$ sleep 1');
    // Still running once the moment after Enter is over: not the empty line it waits on.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(s.shown()).toBe('$ sleep 1');
    expect(s.view.caretHidden()).toBe(true);
    // What it prints shows after a moment (it could be done by then, the next prompt a frame
    // later), the caret after it; the next empty line again not.
    await s.write('done');
    expect(s.shown()).toBe('$ sleep 1');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(s.shown()).toBe('$ sleep 1\ndone');
    expect(s.view.caretHidden()).toBe(false);
    await s.write('\r\n');
    expect(s.shown()).toBe('$ sleep 1\ndone');
    expect(s.view.caretHidden()).toBe(true);
    // The next prompt: the caret on it.
    await s.write(`${D(0)}${A}$ ${B}`);
    expect(s.shown()).toBe('$');
    expect(s.view.caretHidden()).toBe(false);
  });

  it('keeps the prompt as it was after Enter with the output before the start mark', async () => {
    // Through ConPTY the marks can come a frame after the output they go with.
    const s = setup(6);
    await s.write(`${A}$ ${B}`);
    await s.write('docker ps');
    s.t.input('\r');
    await s.write('\r\nerror one\r\nerror two\r\n');
    expect(s.shown()).toBe('$ docker ps');
    await s.write(`${E('docker ps')}${C}`);
    expect(s.shown()).toBe('$ docker ps');
    await s.write(`${D(1)}${A}$ ${B}`);
    expect(s.view.held()).toBeNull();
    expect(s.shown()).toBe('$');
  });

  it('shows a new line put into the command with Alt+Enter right away', async () => {
    const s = setup(6);
    await s.write(`${A}$ ${B}`);
    await s.write('echo a');
    s.t.input('\x1b\r');
    await s.write('\r\n> ');
    expect(s.shown()).toBe('$ echo a\n>');
  });

  it('shows a password prompt right after Enter', async () => {
    const s = setup(6);
    await s.write(`${A}$ ${B}`);
    await s.write('sudo ls');
    s.t.input('\r');
    await s.write(`\r\n${E('sudo ls')}${C}[sudo] password for me: `);
    expect(s.shown()).toBe('$ sudo ls\n[sudo] password for me:');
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

  it('makes a card of Enter on an empty line of Termwire’s prompt (bash)', async () => {
    const s = setup();
    // Termwire's prompt: a row for the chips and one of space, then the line typed on.
    const prompt = `${A}\r\n\r\n${B}`;
    await s.write(prompt);
    await s.write(`ls\r\n${E('ls')}${C}a\r\n${D(0)}${prompt}`);
    s.t.input('\r');
    // Bash sends no command marks for an empty line; the chips' values come after the prompt
    // mark, then readline draws the prompt's lines.
    await s.write(`\r\n${D(0)}${A}`);
    expect(s.cards.map((c) => c.command)).toEqual(['ls', '']);
    // As tall as the prompt before its lines are drawn, the caret not on the chips' row.
    expect(s.view.window().rows).toBe(3);
    expect(s.view.caretHidden()).toBe(true);
    await s.write(`\r\n\r\n${B}`);
    expect(s.view.window().rows).toBe(3);
    // Not a card of an empty prompt without Enter (the screen cleared, drawn again).
    await s.write(`${D(0)}${prompt}`);
    expect(s.cards.map((c) => c.command)).toEqual(['ls', '']);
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

/** How long background output takes to settle into a block, with some slack. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 250));
const text = (lines: { runs: { text: string }[] }[]) =>
  lines.map((l) => l.runs.map((r) => r.text).join(''));

describe('background blocks', () => {
  const LINE = '\x1b]633;P;Redraw=line\x07';
  const PROMPT = '\x1b]633;P;Redraw=prompt\x07';

  it('makes a block of output at the prompt and asks the shell to draw the line again (bash)', async () => {
    const redraws: string[] = [];
    const s = setup(10, { redraws });
    await s.write(`${A}${LINE}user$ ${B}`);
    await s.write('git st');
    await s.write('BG1\r\nBG2\r\n');
    // Meanwhile the prompt shows as it was, without the output that came through it.
    expect(text(s.view.held() ?? [])).toEqual(['user$ git st']);
    await settled();
    expect(redraws).toEqual([REDRAW_KEY]);
    expect(text(s.view.held() ?? [])).toEqual(['user$ git st']);
    // bash draws the line again where the cursor is.
    await s.write(`\r\x1b[K\ruser$ ${B}git st`);
    expect(s.view.held()).toBeNull();
    const bg = s.cards[s.cards.length - 1];
    expect(bg?.kind).toBe('background');
    expect(bg?.outputText).toBe('BG1\nBG2');
    expect(s.shown()).toBe('user$ git st');
    // The command typed meanwhile is a block of its own, without the background output.
    await s.write(`atus\r\n${E('git status')}${C}fatal\r\n${D(128)}${A}${LINE}user$ ${B}`);
    const cmd = s.cards[s.cards.length - 1];
    expect(cmd?.command).toBe('git status');
    expect(text(cmd?.prompt ?? [])).toEqual(['user$ git status']);
    expect(cmd?.outputText).toBe('fatal');
    expect(s.shown()).toBe('user$');
  });

  it('keeps output that comes again soon after the line was drawn again in a block of its own', async () => {
    const redraws: string[] = [];
    const s = setup(12, { redraws });
    await s.write(`${A}${LINE}user$ ${B}`);
    await s.write('BG1\r\n');
    await settled();
    await s.write(`\r\x1b[K\ruser$ ${B}`);
    expect(s.cards.map((c) => c.outputText)).toEqual(['BG1']);
    // A dev server writes again a moment later: not an answer to the key asking for the line.
    await s.write('BG2\r\n');
    await settled();
    expect(redraws).toHaveLength(2);
    await s.write(`\r\x1b[K\ruser$ ${B}`);
    expect(s.cards.map((c) => c.outputText)).toEqual(['BG1', 'BG2']);
    expect(s.shown()).toBe('user$');
  });

  it('does not take what zsh draws for the key as output', async () => {
    const redraws: string[] = [];
    const s = setup(12, { redraws });
    await s.write(`${A}${PROMPT}~/src\r\nuser$ ${B}`);
    await s.write('BG1\r\n');
    await settled();
    expect(redraws).toHaveLength(1);
    await s.write(`\r\x1b[A~/src\x1b[K\r\nuser$ ${B}\x1b[K`);
    await settled();
    expect(redraws).toHaveLength(1);
    expect(s.cards.map((c) => c.outputText)).toEqual(['BG1']);
    expect(s.shown()).toBe('~/src\nuser$');
  });

  it('leaves room for all of a prompt that zsh draws again from its first row', async () => {
    const redraws: string[] = [];
    const s = setup(12, { redraws });
    await s.write(`${A}${PROMPT}~/src\r\nuser$ ${B}`);
    await s.write('BG1\r\nhalf');
    await settled();
    expect(redraws).toHaveLength(1);
    // zsh goes up from the line typed on to the prompt's first row.
    await s.write(`\r\x1b[A~/src\x1b[K\r\nuser$ ${B}\x1b[K`);
    expect(s.cards[s.cards.length - 1]?.outputText).toBe('BG1\nhalf');
    expect(s.shown()).toBe('~/src\nuser$');
  });

  it('does not ask a shell that drew its prompt again by itself (zsh after a job)', async () => {
    const redraws: string[] = [];
    const s = setup(12, { redraws });
    await s.write(`${A}${PROMPT}user$ ${B}`);
    await s.write('git st');
    await s.write(
      `BG1\r\nBG2\r\n\r\r\n[1]  + done       ( sleep 1 )\r\n\x1b[Juser$ ${B}git st\x1b[K`,
    );
    await settled();
    expect(redraws).toEqual([]);
    expect(s.cards[s.cards.length - 1]?.outputText).toBe(
      'BG1\nBG2\n\n[1]  + done       ( sleep 1 )',
    );
    expect(s.shown()).toBe('user$ git st');
  });

  it('takes the new prompt of a shell that draws it with its marks (fish)', async () => {
    const redraws: string[] = [];
    const s = setup(12, { redraws });
    await s.write(`${A}${PROMPT}user$ ${B}`);
    await s.write('git st');
    await s.write('BG1\r\n');
    await s.write(`\r\nfish: Job 1 has ended\r\n\r${A}${PROMPT}user$ ${B}git st\x1b[K`);
    await settled();
    expect(redraws).toEqual([]);
    expect(s.cards[s.cards.length - 1]?.outputText).toBe('BG1\n\nfish: Job 1 has ended');
    expect(s.shown()).toBe('user$ git st');
    await s.write(`atus\r\n${E('git status')}${C}ok\r\n${D(0)}${A}${PROMPT}user$ ${B}`);
    expect(text(s.cards[s.cards.length - 1]?.prompt ?? [])).toEqual(['user$ git status']);
  });

  it('leaves output that answers a key alone (a list of completions)', async () => {
    const redraws: string[] = [];
    const s = setup(10, { redraws, typedAt: () => Date.now() });
    await s.write(`${A}${LINE}user$ ${B}`);
    await s.write('ls\r\na.txt  b.txt\r\nuser$ ls');
    await settled();
    expect(redraws).toEqual([]);
    expect(s.cards.filter((c) => c.kind === 'background')).toEqual([]);
  });

  it('waits for PowerShell to draw all of its prompt again under the output', async () => {
    const FULL = '\x1b]633;P;Redraw=full\x07';
    const redraws: string[] = [];
    const s = setup(12, { redraws });
    await s.write(`${A}${FULL}PS> ${B}`);
    await s.write('git st');
    await s.write('BG1\r\nBG2\r\n');
    await settled();
    // Asked once, and the terminal's cursor is not moved: PowerShell's console keeps its own.
    expect(redraws).toEqual([PROMPT_REDRAW_KEY]);
    expect(text(s.view.held() ?? [])).toEqual(['PS> git st']);
    await settled();
    expect(redraws).toHaveLength(1);
    expect(s.cards.filter((c) => c.kind === 'background')).toEqual([]);
    // PSReadLine draws the prompt with its marks where the cursor is, then the line.
    await s.write(`\x1b]633;D\x07${A}${FULL}PS> ${B}git st`);
    expect(s.view.held()).toBeNull();
    expect(s.cards.map((c) => `${c.kind}:${c.outputText}`)).toEqual(['background:BG1\nBG2']);
    expect(s.shown()).toBe('PS> git st');
    await s.write(`atus\r\n${E('git status')}${C}fatal\r\n${D(1)}${A}${FULL}PS> ${B}`);
    const cmd = s.cards[s.cards.length - 1];
    expect(text(cmd?.prompt ?? [])).toEqual(['PS> git status']);
    expect(cmd?.outputText).toBe('fatal');
  });

  it('leaves the output where it is when PowerShell does not draw its prompt again', async () => {
    const redraws: string[] = [];
    const s = setup(12, { redraws });
    await s.write(`${A}\x1b]633;P;Redraw=full\x07PS> ${B}`);
    await s.write('BG1\r\n');
    await new Promise((resolve) => setTimeout(resolve, 1800));
    expect(redraws).toHaveLength(1);
    expect(s.view.held()).toBeNull();
    expect(s.cards.filter((c) => c.kind === 'background')).toEqual([]);
  });

  it('needs a shell that can draw its prompt again', async () => {
    const redraws: string[] = [];
    const s = setup(10, { redraws });
    await s.write(`${A}user$ ${B}`);
    await s.write('BG1\r\n');
    await settled();
    expect(redraws).toEqual([]);
    expect(s.cards.filter((c) => c.kind === 'background')).toEqual([]);
  });
});

describe('block view through ConPTY', () => {
  /** Termwire's prompt: a row for its chips, one of space, then the line typed on. */
  const PROMPT = `${A}\r\n\r\n${B}`;

  /** A terminal and the ConPTY in front of the shell, both written to. */
  function conpty(rows: number) {
    const moved: number[] = [];
    const s = setup(rows, { conpty: true, moved });
    const screen = new ConPtyScreen(s.t.cols, s.t.rows);
    const write = (d: string) => {
      screen.write(d);
      return s.write(d);
    };
    /** Resizes both; ConPTY paints the screen again. */
    const resize = async (cols: number, height: number) => {
      s.t.resize(cols, height);
      screen.resize(cols, height);
      await s.write(screen.paint());
    };
    const fail = (cmd: string) =>
      write(`${cmd}\r\n${E(cmd)}${C}${cmd}: not found ${'x'.repeat(30)}\r\n${D(1)}${PROMPT}`);
    const cursor = () => s.t.buffer.active.baseY + s.t.buffer.active.cursorY;
    return { ...s, screen, write, resize, fail, cursor, moved };
  }

  it('keeps the prompt where ConPTY paints it after a resize, the rows above hidden', async () => {
    const s = conpty(8);
    await s.write(`Welcome\r\n${PROMPT}`);
    for (const cmd of ['one', 'two', 'three']) await s.fail(cmd);
    // Taller: rows are added under the prompt, the output stays in the scrollback.
    await s.resize(40, 12);
    expect(s.shown()).toBe('\n\n');
    // Narrower: the terminal pushes the rows it rewraps into its scrollback; ConPTY, which has
    // none, moves them down. The prompt is where ConPTY painted it.
    await s.resize(20, 12);
    expect(s.shown()).toBe('\n\n');
    expect(s.lastBlock().prompt.line).toBe(s.cursor() - 2);
    expect(s.view.firstLiveRow()).toBe(s.cursor() - 2);
    expect(s.moved).toEqual([s.cursor()]);
    // Wider again: ConPTY's rows move up.
    await s.resize(40, 12);
    expect(s.shown()).toBe('\n\n');
    expect(s.lastBlock().prompt.line).toBe(s.cursor() - 2);
    // The next command's card has its own prompt, not rows ConPTY painted elsewhere.
    await s.fail('four');
    const card = s.cards[s.cards.length - 1];
    expect(card?.command).toBe('four');
    expect(card?.prompt.map((l) => l.runs.map((r) => r.text).join(''))).toEqual(['', '', 'four']);
    expect(s.shown()).toBe('\n\n');
  });

  it('keeps the prompt still when ConPTY passes on the line break after Enter', async () => {
    const s = conpty(8);
    await s.write(`Welcome\r\n${PROMPT}`);
    // A resize ConPTY has not answered by painting the screen again (yet).
    s.t.resize(40, 10);
    await s.write('docker ps');
    s.t.input('\r');
    // PSReadLine's line break, as ConPTY passes it on: the cursor hidden, CR LF, put on the
    // next row, shown again.
    const row = s.t.buffer.active.cursorY + 2;
    await s.write(`\x1b[?25l\r\n\x1b[${String(row)};1H\x1b[?25h`);
    expect(s.moved).toEqual([]);
    expect(s.shown()).toBe('\n\ndocker ps');
    expect(s.view.caretHidden()).toBe(true);
  });

  it('keeps the prompt that follows a line typed over several rows', async () => {
    const s = conpty(8);
    await s.write(`${A}PS C:\\> ${B}`);
    for (const cmd of ['one', 'two', 'three']) await s.fail(cmd);
    await s.write(`${A}PS C:\\> ${B}`);
    await s.resize(40, 12);
    await s.write(`echo ${'y'.repeat(40)}`);
    await s.resize(30, 12);
    expect(s.shown()).toBe(`PS C:\\> echo ${'y'.repeat(17)}\n${'y'.repeat(23)}`);
    expect(s.lastBlock().prompt.line).toBe(s.cursor() - 1);
  });

  it('does not show the cards again while ConPTY paints the screen in parts', async () => {
    const s = conpty(8);
    await s.write(`Welcome\r\n${PROMPT}`);
    await s.fail('one');
    expect(s.shown()).toBe('\n\n');
    s.t.resize(30, 8);
    s.screen.resize(30, 8);
    const paint = s.screen.paint();
    const half = paint.indexOf('\x1b[4;1H');
    await s.write(paint.slice(0, half));
    expect(s.shown()).toBe('\n\n');
    await s.write(paint.slice(half));
    expect(s.shown()).toBe('\n\n');
  });

  it('follows a terminal cleared in place once it is not painting the screen again', async () => {
    const s = conpty(8);
    await s.write(`Welcome\r\n${PROMPT}`);
    await s.fail('one');
    // Ctrl+L redrawn by ConPTY, at the top of the screen.
    await s.write(`\x1b[H\x1b[2J${PROMPT}`);
    expect(s.lastBlock().prompt.line).toBe(s.t.buffer.active.baseY);
    expect(s.shown()).toBe('\n\n');
  });
});

describe('mayDrawBelow', () => {
  it('tells keys a shell may answer under the line from text typed', () => {
    expect(mayDrawBelow('a')).toBe(false);
    expect(mayDrawBelow('git status')).toBe(false);
    expect(mayDrawBelow('\x7f')).toBe(false);
    expect(mayDrawBelow('\t')).toBe(true);
    expect(mayDrawBelow('\r')).toBe(true);
    expect(mayDrawBelow('\x12')).toBe(true);
    expect(mayDrawBelow('\x1b[B')).toBe(true);
  });

  it('takes output soon after Enter only as its answer', () => {
    expect(answeredAt('a', 5000)).toBeNull();
    expect(answeredAt('\t', 5000)).toBe(5000);
    expect(answeredAt('\r', 5000)).toBe(4300);
  });
});
