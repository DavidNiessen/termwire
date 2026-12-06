// SPDX-License-Identifier: GPL-3.0-or-later
import { Terminal } from '@xterm/xterm';
import { afterEach, describe, expect, it } from 'vitest';

import { ConPtyScreen } from '@/lib/ipc/mockConpty';

import { attachBlocks } from '../blocks';
import { boxCells, overlayRow } from '../inputBox';
import { KEY_SETS } from '../integrationKeys';
import { attachPromptEditor } from '../promptEditor';
import { attachBlockView, type Card, type ViewMode } from './controller';

const { clear: CLEAR_KEY, accept: ACCEPT_KEY } = KEY_SETS.csi;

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
    // A card captured again replaces the one it was (as the view does).
    onCards: (c) => {
      for (const card of c) {
        const at = cards.findIndex((x) => x.key === card.key);
        if (at >= 0) cards[at] = card;
        else cards.push(card);
      }
    },
    onClear: () => {
      cleared++;
      cards.length = 0;
    },
    onMode: (m) => modes.push(m),
    onChange: () => undefined,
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
  return {
    t,
    tracker,
    view,
    cards,
    modes,
    write,
    shown,
    run,
    lastBlock,
    cleared: () => cleared,
  };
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

  it('finds the prompt after Clear-Host through ConPTY, which marks it before it clears', async () => {
    const moved: number[] = [];
    const s = setup(8, { conpty: true, moved });
    // Termwire's prompt in PowerShell: two empty rows (the chips', then a gap), then the line.
    const prompt = `${A}\r\n\r\n${B}`;
    await s.write(`Welcome\r\n${prompt}`);
    await s.write(`ls\r\n${E('ls')}${C}a.txt\r\n${D(0)}${prompt}`);
    // `clear`: its end and the next prompt's marks first, on rows the clear then empties; the
    // prompt painted on the cleared screen after them.
    await s.write(`clear\r\n${E('clear')}${C}${D(0)}${A}${B}`);
    await s.write('\x1b[?25l\x1b[H\x1b[2J\r\n\r\n\x1b[?25h');
    const buf = s.t.buffer.active;
    const b = s.lastBlock();
    expect(b.command).toBe('');
    expect([b.prompt.line - buf.baseY, buf.cursorY]).toEqual([0, 2]);
    expect(moved.at(-1)).toBe(buf.baseY + 2);
    expect(s.view.window().rows).toBe(3);
  });

  it('shows cards for prompts marked with OSC 633, as PowerShell marks them', async () => {
    const s = setup();
    await s.write(`Welcome\r\n\x1b]633;A\x07PS> \x1b]633;B\x07`);
    expect(s.view.mode()).toBe('blocks');
    expect(s.cards.map((c) => [c.kind, c.outputText])).toEqual([['text', 'Welcome']]);
    expect(s.shown()).toBe('PS>');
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

  it('hides the caret from a command’s end until the next prompt is drawn, when they come apart', async () => {
    const s = setup();
    await s.write(`${A}$ ${B}`);
    await s.write('make');
    s.t.input('\r');
    await s.write(`\r\n${E('make')}${C}built\r\n`);
    await new Promise((resolve) => setTimeout(resolve, 200));
    // The shell writes the end, the next prompt's marks and its text separately (bash with
    // printf, then readline); over SSH they can come in packets of their own. Meanwhile the
    // cursor waits at the start of the row the prompt goes to.
    await s.write(D(0));
    expect(s.view.caretHidden()).toBe(true);
    await s.write(A);
    expect(s.view.caretHidden()).toBe(true);
    await s.write('$ ');
    expect(s.view.caretHidden()).toBe(false);
    await s.write(B);
    expect(s.view.caretHidden()).toBe(false);
    expect(s.shown()).toBe('$');
  });

  it('shows the caret after a command’s end once something is drawn, with or without marks', async () => {
    const s = setup();
    await s.write(`${A}$ ${B}`);
    await s.write('exec sh');
    s.t.input('\r');
    await s.write(`\r\n${E('exec sh')}${C}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await s.write(D(0));
    expect(s.view.caretHidden()).toBe(true);
    // A shell that marks nothing draws its prompt: the caret is after it.
    await s.write('$ ');
    expect(s.view.caretHidden()).toBe(false);
    // An empty prompt that is marked: the caret is at its input.
    await s.write(`\r\n${A}`);
    await s.write(`${D(0)}${A}`);
    expect(s.view.caretHidden()).toBe(true);
    await s.write(B);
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
  const EDITOR = `\x1b]633;P;Keys=${NONCE};csi\x07\x1b]633;P;Editor=${NONCE}\x07`;
  const P = '\x1b]133;P;k=i\x07';
  const PROMPT = `${A}${EDITOR}${P}me$ ${B}`;

  /** The block view with the command at the prompt edited in the app (see `promptEditor.ts`). */
  function withEditor(rows = 12) {
    const s = setup(rows);
    const sent: string[] = [];
    const editor = attachPromptEditor(s.t, {
      send: (d) => sent.push(d),
      nonce: () => NONCE,
      allowed: () => true,
      onPromptMoved: (line, input, background) => {
        s.tracker.movePrompt(line, input);
        if (background) s.view.background();
      },
    });
    /** The rows shown, with the input box over them (see `inputBox.ts`). */
    const shown = () => {
      const buf = s.t.buffer.active;
      const v = editor.view();
      const cells = v ? boxCells(v.text, v.anchor, s.t.cols) : [];
      const { skip, rows } = s.view.window();
      const out: string[] = [];
      for (let y = skip; y < skip + rows; y++) {
        const line = buf.getLine(buf.viewportY + y);
        const chars: (string | null)[] = [];
        for (let x = 0; x < s.t.cols; x++) {
          const ch = line?.getCell(x)?.getChars() ?? '';
          chars.push(ch === '' ? null : ch);
        }
        const over = cells.filter((c) => c.row === buf.viewportY + y);
        out.push(over.length > 0 ? overlayRow(chars, over, s.t.cols) : chars.join('').trimEnd());
      }
      return out.join('\n');
    };
    return { ...s, editor, sent, shown };
  }
  const bgText = (cards: Card[]) =>
    cards.filter((c) => c.kind === 'background').map((c) => c.outputText);

  it('makes a block of output that comes while a command is typed, the prompt under it', async () => {
    const s = withEditor();
    s.editor.write(PROMPT);
    await settled();
    s.editor.input('git st');
    s.editor.write('BG1\r\nBG2\r\n');
    await settled();
    expect(bgText(s.cards)).toEqual(['BG1\nBG2']);
    expect(s.shown()).toBe('me$ git st');
    // The command typed meanwhile is a block of its own, without the background output.
    s.editor.input('atus\r');
    await settled();
    expect(s.sent).toEqual([`${CLEAR_KEY}git status${ACCEPT_KEY}`]);
    s.editor.write(`git status\r\n${E('git status')}${C}fatal\r\n${D(128)}${PROMPT}`);
    await settled();
    const cmd = s.cards[s.cards.length - 1];
    expect(cmd?.command).toBe('git status');
    expect(text(cmd?.prompt ?? [])).toEqual(['me$ git status']);
    expect(cmd?.outputText).toBe('fatal');
    expect(s.shown()).toBe('me$');
  });

  it('keeps all output until the next command in one block, also a line written in parts', async () => {
    const s = withEditor();
    s.editor.write(PROMPT);
    await settled();
    s.editor.write('BG1\r\n');
    await settled();
    s.editor.write('50%');
    await settled();
    s.editor.write('\r100%\r\n');
    await settled();
    expect(bgText(s.cards)).toEqual(['BG1\n100%']);
    expect(s.shown()).toBe('me$');
    // A command ran: output after it is a block of its own.
    await s.run('ls', 'a.txt\r\n');
    s.editor.write(`${EDITOR}${P}me$ ${B}`);
    await settled();
    s.editor.write('BG2\r\n');
    await settled();
    expect(bgText(s.cards)).toEqual(['BG1\n100%', 'BG2']);
  });

  it('takes the prompt a shell draws again under a job’s report as the prompt (zsh)', async () => {
    const s = withEditor();
    s.editor.write(PROMPT);
    await settled();
    s.editor.input('git st');
    s.editor.write(`hi\r\n\r\r\n[1]  + done       sleep 1\r\n\r\x1b[J${P}me$ ${B}\x1b[K`);
    await settled();
    expect(bgText(s.cards)).toEqual(['hi\n\n[1]  + done       sleep 1']);
    expect(s.shown()).toBe('me$ git st');
  });
});

describe('background blocks through ConPTY', () => {
  const EDITOR = `\x1b]633;P;Keys=${NONCE};csi\x07\x1b]633;P;Editor=${NONCE};redraw\x07`;
  const P = '\x1b]133;P;k=i\x07';
  const PROMPT = `${A}${EDITOR}${P}me$ ${B}`;
  /** The shell drawing its prompt again where the cursor is. */
  const REDRAWN = `${P}me$ ${B}`;
  /** bash drawing it again: it clears the cursor's row first. */
  const BASH_REDRAWN = `\r\x1b[K\r${REDRAWN}`;
  /** How long the prompt counts as being painted, with some slack. */
  const painted = () => new Promise((resolve) => setTimeout(resolve, 300));

  /**
   * The block view with the command edited in the app, where ConPTY paints the screen: the shell
   * draws its prompt again when asked (see `promptEditor.ts`).
   */
  function withEditor(rows = 12) {
    const s = setup(rows, { conpty: true });
    const sent: string[] = [];
    const editor = attachPromptEditor(s.t, {
      send: (d) => sent.push(d),
      nonce: () => NONCE,
      allowed: () => true,
      repaints: () => true,
      onPromptMoved: (line, input, background, from) => {
        s.tracker.movePrompt(line, input);
        if (background) s.view.background(from ? { from, input } : undefined);
      },
      onRedraw: (from) => s.view.noteBackground(from),
    });
    return { ...s, editor, sent };
  }
  const bgText = (cards: Card[]) =>
    cards.filter((c) => c.kind === 'background').map((c) => c.outputText);

  it('makes a block of only the output, the prompt it came after hidden', async () => {
    const s = withEditor();
    s.editor.write(PROMPT);
    await painted();
    s.editor.input('git st');
    s.editor.write('JOB1\r\nJOB2\r\n');
    await settled();
    expect(s.sent).toEqual([KEY_SETS.csi.redraw]);
    s.editor.write(REDRAWN);
    await settled();
    expect(bgText(s.cards)).toEqual(['JOB1\nJOB2']);
    expect(s.shown()).toBe('me$');
    expect(s.editor.view()?.anchor).toEqual({ line: 2, col: 4 });
    // More of it: the same block, without the prompt it came after.
    await painted();
    s.editor.write('JOB3\r\n');
    await settled();
    s.editor.write(REDRAWN);
    await settled();
    expect(bgText(s.cards)).toEqual(['JOB1\nJOB2\nJOB3']);
    expect(s.shown()).toBe('me$');
    // The command typed meanwhile is a block of its own.
    s.editor.input('atus\r');
    s.editor.write(`git status\r\n${E('git status')}${C}fatal\r\n${D(128)}${PROMPT}`);
    await settled();
    const cmd = s.cards[s.cards.length - 1];
    expect(cmd?.command).toBe('git status');
    expect(text(cmd?.prompt ?? [])).toEqual(['me$ git status']);
    expect(bgText(s.cards)).toEqual(['JOB1\nJOB2\nJOB3']);
  });

  it('keeps the last line bash clears before it draws the prompt there', async () => {
    const s = withEditor();
    s.editor.write(PROMPT);
    await painted();
    s.editor.write('\r\nJOB1\r\n50%');
    // It is not through: asked for a moment later.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(s.sent).toEqual([KEY_SETS.csi.redraw]);
    s.editor.write(BASH_REDRAWN);
    await settled();
    expect(s.t.buffer.active.getLine(2)?.translateToString(true)).toBe('me$ ');
    expect(bgText(s.cards)).toEqual(['JOB1\n50%']);
    expect(s.shown()).toBe('me$');
  });

  it('keeps a line the terminal wrapped that bash clears the end of', async () => {
    const s = withEditor();
    s.editor.write(PROMPT);
    await painted();
    const long = 'x'.repeat(50);
    s.editor.write(`\r\n${long}`);
    await new Promise((resolve) => setTimeout(resolve, 400));
    s.editor.write(BASH_REDRAWN);
    await settled();
    expect(bgText(s.cards)).toEqual([long]);
    // Placed again as the prompt is painted (the same output): not twice.
    const input = s.t.buffer.active.baseY + s.t.buffer.active.cursorY;
    s.view.background({ from: { line: 0, col: 4 }, input });
    expect(bgText(s.cards)).toEqual([long]);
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
