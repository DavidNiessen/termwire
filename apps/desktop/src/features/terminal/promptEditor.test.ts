// SPDX-License-Identifier: GPL-3.0-or-later
import { Terminal } from '@xterm/xterm';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { KEY_SETS } from './integrationKeys';
import { boxCells, caretCell, overlayRow } from './inputBox';
import { selectKey } from './lineEditor';
import { attachPromptEditor, splitMarks, visible, type PromptEditor } from './promptEditor';

const NONCE = 'abcdefghijklmnop0123';
const OSC = (s: string) => `\x1b]${s}\x07`;
const A = OSC('133;A');
const B = OSC('133;B');
const C = OSC('133;C');
const P = OSC('133;P;k=i');
/** The keys the scripts of bash, zsh and fish 3 bind, as they report them. */
const { take: TAKE_KEY, clear: CLEAR_KEY, accept: ACCEPT_KEY } = KEY_SETS.csi;
const keysReport = (set: string) => OSC(`633;P;Keys=${NONCE};${set}`);
const EDITOR = `${keysReport('csi')}${OSC(`633;P;Editor=${NONCE}`)}`;
/** What zsh writes for its prompt (`me$ `), as captured from a real one. */
const ZSH_PROMPT = `${A}${OSC('633;P;Newline=key')}${EDITOR}${OSC('633;P;Jobs=')}\r\x1b[0m\x1b[27m\x1b[24m\x1b[J${P}me$ ${B}\x1b[K\x1b[?2004h`;
/** zsh drawing its prompt again under a job's report. */
const ZSH_REDRAW = `\r\x1b[0m\x1b[27m\x1b[24m\x1b[J${P}me$ ${B}\x1b[K`;

let term: Terminal | null = null;
afterEach(() => {
  term?.dispose();
  term = null;
});

/** Lets the terminal parse what was written, and the editor do what waited for it. */
async function settle(): Promise<void> {
  for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 5));
}

function setup(opts: { repaints?: boolean } = {}) {
  const t = new Terminal({ cols: 40, rows: 10, allowProposedApi: true });
  term = t;
  const sent: string[] = [];
  const moves: {
    line: number;
    input: number;
    background: boolean;
    from?: { line: number; col: number };
  }[] = [];
  const redraws: { line: number; col: number }[] = [];
  const editor: PromptEditor = attachPromptEditor(t, {
    send: (d) => sent.push(d),
    nonce: () => NONCE,
    allowed: () => true,
    history: () => ['ls -l'],
    onPromptMoved: (line, input, background, from) =>
      moves.push({ line, input, background, ...(from ? { from } : {}) }),
    onRedraw: (from) => redraws.push(from),
    repaints: () => opts.repaints ?? false,
  });
  /** The terminal's rows as they are, without the input box. */
  const grid = () => {
    const buf = t.buffer.active;
    const rows: string[] = [];
    for (let y = 0; y <= buf.baseY + buf.cursorY; y++) {
      rows.push(buf.getLine(y)?.translateToString(true) ?? '');
    }
    while (rows.length > 0 && rows[rows.length - 1] === '') rows.pop();
    return rows;
  };
  /** The rows as they show, with the input box over them. */
  const screen = () => {
    const buf = t.buffer.active;
    const view = editor.view();
    const cells = view ? boxCells(view.text, view.anchor, t.cols) : [];
    const last = cells.reduce((n, c) => Math.max(n, c.row), buf.baseY + buf.cursorY);
    const rows: string[] = [];
    for (let y = 0; y <= last; y++) {
      const line = buf.getLine(y);
      const over = cells.filter((c) => c.row === y);
      if (over.length === 0) {
        rows.push(line?.translateToString(true) ?? '');
        continue;
      }
      const chars: (string | null)[] = [];
      for (let x = 0; x < t.cols; x++) {
        const ch = line?.getCell(x)?.getChars() ?? '';
        chars.push(ch === '' ? null : ch);
      }
      rows.push(overlayRow(chars, over, t.cols));
    }
    while (rows.length > 0 && rows[rows.length - 1] === '') rows.pop();
    return rows;
  };
  /** Where the caret shows: the input box's, or the terminal's. */
  const cursor = () => {
    const view = editor.view();
    if (view && view.cursor !== null) return caretCell(view.text, view.cursor, view.anchor, t.cols);
    const buf = t.buffer.active;
    return { row: buf.baseY + buf.cursorY, col: buf.cursorX };
  };
  return { t, editor, sent, moves, redraws, screen, grid, cursor };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** How long the prompt counts as being painted (`PAINT_MS`), and a little more. */
const PAINTED_MS = 300;
/** bash's prompt (`me$ `) where the script binds the key that draws it again. */
const REDRAW_PROMPT = `${A}${keysReport('csi')}${OSC(`633;P;Editor=${NONCE};redraw`)}${P}me$ ${B}`;
/** The shell drawing the prompt again where the cursor is. */
const REDRAWN = `${P}me$ ${B}`;

describe('splitMarks', () => {
  it('finds the marks, and keeps one cut off for the next write', () => {
    const { pieces, rest } = splitMarks(`out${A}me$ ${B}x\x1b]133;`);
    expect(pieces).toEqual([
      { text: 'out' },
      { mark: 'A', raw: A },
      { text: 'me$ ' },
      { mark: 'B', raw: B },
      { text: 'x' },
    ]);
    expect(rest).toBe('\x1b]133;');
    expect(splitMarks(`${rest}C\x07`).pieces).toEqual([{ mark: 'C', raw: C }]);
  });

  it('goes on past a long report cut off at the end, its rest hidden in the next writes', () => {
    const names = Array.from({ length: 600 }, (_, i) => `Get-Thing${String(i)}`).join(',');
    const report = OSC(`633;P;TermwireCommands=${names}`);
    const first = splitMarks(`out${report.slice(0, 2000)}`);
    expect(first.rest).toBe('');
    expect(first.open).toBe(true);
    expect(first.pieces).toEqual([{ text: 'out' }, { text: report.slice(0, 2000) }]);
    expect(visible(report.slice(0, 2000))).toBe(false);
    const middle = splitMarks(report.slice(2000, 4000), true);
    expect(middle).toEqual({
      pieces: [{ text: report.slice(2000, 4000), hidden: true }],
      rest: '',
      open: true,
    });
    const last = splitMarks(`${report.slice(4000)}after${A}`, true);
    expect(last.open).toBe(false);
    expect(last.pieces).toEqual([
      { text: report.slice(4000), hidden: true },
      { text: 'after' },
      { mark: 'A', raw: A },
    ]);
  });

  it('ends a report it went on past at an escape that starts something else', () => {
    const { pieces, open } = splitMarks(`tail of it\x1b[31mred`, true);
    expect(open).toBe(false);
    expect(pieces).toEqual([{ text: 'tail of it', hidden: true }, { text: '\x1b[31mred' }]);
  });

  it('reads the line the shell reports', () => {
    expect(splitMarks(OSC(`633;P;Line=${NONCE};ls`)).pieces).toEqual([
      { mark: 'line', raw: OSC(`633;P;Line=${NONCE};ls`), value: `${NONCE};ls` },
    ]);
  });
});

describe('visible', () => {
  it('tells output from what only moves the cursor or reports', () => {
    expect(visible('hi\r\n')).toBe(true);
    expect(visible('\r\r\n\x1b[K\x1b[?2004h\x1b[0m')).toBe(false);
    expect(visible(OSC('633;P;Jobs=12'))).toBe(false);
    expect(visible('\x1b[10D          \x1b[10D')).toBe(false);
  });
});

describe('attachPromptEditor', () => {
  it('keeps the keys at a prompt and draws the line where the shell would', async () => {
    const { editor, sent, screen, grid, cursor } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    expect(editor.state()).toBe('editing');
    expect(editor.input('echo hi')).toBe(true);
    expect(editor.input('\x1b[D\x1b[D')).toBe(true);
    await settle();
    expect(sent).toEqual([]);
    expect(screen()).toEqual(['me$ echo hi']);
    // Shown by the input box, over the terminal: nothing of it in the terminal's grid.
    expect(grid()).toEqual(['me$ ']);
    expect(editor.view()).toEqual({ text: 'echo hi', cursor: 5, anchor: { line: 0, col: 4 } });
    expect(cursor()).toEqual({ row: 0, col: 9 });
    expect(editor.line()).toEqual({ text: 'echo hi', cursor: 5 });
  });

  it('runs the command by sending all of it at once', async () => {
    const { t, editor, sent, screen, grid } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    editor.input('echo hi\r');
    await settle();
    expect(t.modes.bracketedPasteMode).toBe(true);
    expect(sent).toEqual([`${CLEAR_KEY}\x1b[200~echo hi\x1b[201~${ACCEPT_KEY}`]);
    expect(editor.state()).toBe('submitted');
    // The command stays in the input box (without a caret) until the shell draws it.
    expect(screen()).toEqual(['me$ echo hi']);
    expect(grid()).toEqual(['me$ ']);
    expect(editor.view()?.cursor).toBeNull();
    editor.write(`echo hi\r\r\n${C}hi\r\n`);
    await settle();
    expect(editor.state()).toBe('idle');
    expect(editor.view()).toBeNull();
    expect(grid()).toEqual(['me$ echo hi', 'hi']);
    // Keys go to the command now.
    expect(editor.input('y')).toBe(false);
  });

  it('puts output of a background process above the prompt, the line under it', async () => {
    const { editor, sent, screen, cursor, moves } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    editor.input('ls');
    await settle();
    editor.write('hi\r\n');
    await settle();
    expect(screen()).toEqual(['hi', 'me$ ls']);
    expect(cursor()).toEqual({ row: 1, col: 6 });
    expect(moves).toEqual([{ line: 1, input: 1, background: true }]);
    // More of it, without a line break, and then the rest of that line.
    editor.write('50%');
    await settle();
    expect(screen()).toEqual(['hi', '50%', 'me$ ls']);
    editor.write('\r100%\r\n');
    await settle();
    expect(screen()).toEqual(['hi', '100%', 'me$ ls']);
    expect(sent).toEqual([]);
    expect(editor.line()).toEqual({ text: 'ls', cursor: 2 });
  });

  it('handles what a process writes a little at a time in one go once it gets to it', async () => {
    const { t, editor, screen, cursor } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    editor.input('ls');
    await settle();
    // Each wait for the terminal to parse what was written (an empty write).
    const write = t.write.bind(t);
    let waits = 0;
    vi.spyOn(t, 'write').mockImplementation((data, callback) => {
      if (data === '') waits++;
      write(data, callback);
    });
    // A character at a time, faster than the editor gets to them; the first is handled
    // first, the rest together.
    const text = `${'x'.repeat(29)}\r\n`.repeat(6);
    for (const ch of text) editor.write(ch);
    await settle();
    expect(screen()).toEqual([...Array<string>(6).fill('x'.repeat(29)), 'me$ ls']);
    expect(cursor()).toEqual({ row: 6, col: 6 });
    expect(editor.line()).toEqual({ text: 'ls', cursor: 2 });
    expect(waits).toBeLessThan(20);
  });

  it('writes what the shell wrote together to the terminal together, so it never shows part of it', async () => {
    const { t, editor, screen, cursor } = setup();
    const write = t.write.bind(t);
    const writes: string[] = [];
    vi.spyOn(t, 'write').mockImplementation((data, callback) => {
      if (data !== '')
        writes.push(typeof data === 'string' ? data : new TextDecoder().decode(data));
      write(data, callback);
    });
    // A command's end, the next prompt and its marks, in one piece (the terminal parses
    // separate writes in turns when it is busy, and draws a frame between them).
    editor.write(`done\r\n${OSC('133;D;0')}${ZSH_PROMPT}`);
    await settle();
    expect(screen()).toEqual(['done', 'me$ ']);
    expect(cursor()).toEqual({ row: 1, col: 4 });
    // Up to where the editor waits to see the prompt drawn, all at once.
    const first = writes[0] ?? '';
    expect(first.startsWith('done\r\n')).toBe(true);
    expect(first).toContain(`me$ ${B}`);
  });

  it('keeps a report the shell writes after a process’s output after what that output did', async () => {
    const { t, editor, moves } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    editor.input('ls');
    await settle();
    // The prompt moves under the output; the report of the jobs (the job ended) after that, as
    // it came: not handled along with the output.
    const movedAtReport: number[] = [];
    t.parser.registerOscHandler(633, (data) => {
      if (data.startsWith('P;Jobs=')) movedAtReport.push(moves.length);
      return false;
    });
    editor.write('build finished\r\n');
    editor.write(OSC('633;P;Jobs='));
    await settle();
    expect(moves).toEqual([{ line: 1, input: 1, background: true }]);
    expect(movedAtReport).toEqual([1]);
  });

  it('keeps a long report that comes in several writes out of the background', async () => {
    const { editor, moves, screen } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    const names = Array.from({ length: 300 }, (_, i) => `Get-Thing${String(i)}`).join(',');
    const report = OSC(`633;P;TermwireCommands=${names}`);
    for (let i = 0; i < report.length; i += 1000) editor.write(report.slice(i, i + 1000));
    await settle();
    expect(moves).toEqual([]);
    expect(screen()).toEqual(['me$ ']);
  });

  it('takes output that comes before the prompt is drawn as background output', async () => {
    const { editor, moves } = setup();
    editor.write(`${A}${EDITOR}> turbo dev\r\n`);
    await settle();
    editor.write(`\r\x1b[J${P}me$ ${B}`);
    await settle();
    expect(editor.state()).toBe('editing');
    expect(moves).toEqual([{ line: 1, input: 1, background: true }]);
  });

  it('sends keys typed after Enter after the command', async () => {
    const { editor, sent } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    editor.input('ls\r');
    expect(editor.input('x')).toBe(false);
    expect(sent).toEqual([`${CLEAR_KEY}\x1b[200~ls\x1b[201~${ACCEPT_KEY}`]);
  });

  it('sends the lines after Enter in one write after the command, as typed ahead', async () => {
    const { editor, sent } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    editor.input('ls\rpwd\r');
    expect(sent).toEqual([`${CLEAR_KEY}\x1b[200~ls\x1b[201~${ACCEPT_KEY}`, 'pwd\r']);
  });

  it('says what the prompt shows, without where it is on the terminal', async () => {
    const { editor } = setup();
    expect(editor.surface()).toBeNull();
    editor.write(ZSH_PROMPT);
    await settle();
    editor.input('echo hi');
    editor.input(selectKey('char', -1));
    expect(editor.surface()).toEqual({
      text: 'echo hi',
      cursor: 6,
      selection: { anchor: 7, focus: 6 },
      sent: false,
    });
    expect(editor.selectRange(0, 4)).toBe(true);
    expect(editor.surface()?.selection).toEqual({ anchor: 0, focus: 4 });
    editor.selectRange(2, 2);
    expect(editor.surface()).toMatchObject({ cursor: 2, selection: null });
    editor.input('\r');
    // Sent: shown without a caret until the next prompt.
    expect(editor.surface()).toEqual({
      text: 'echo hi',
      cursor: null,
      selection: null,
      sent: true,
    });
    expect(editor.selectRange(0, 1)).toBe(false);
    editor.write(`\r\nhi\r\n${OSC('133;D;0')}${A}${EDITOR}`);
    await settle();
    // The next prompt is being drawn: an empty command.
    expect(editor.surface()).toEqual({ text: '', cursor: 0, selection: null, sent: false });
  });

  it('sends an empty line to the shell, as a terminal does (it is a block of its own)', async () => {
    const { editor, sent, screen } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    editor.input('\r');
    expect(sent).toEqual([`${CLEAR_KEY}\x1b[200~\x1b[201~${ACCEPT_KEY}`]);
    expect(editor.state()).toBe('submitted');
    expect(screen()).toEqual(['me$ ']);
    // Enter again before the next prompt: typed ahead into the shell's line, which reports it
    // at its prompt. An empty line as well.
    expect(editor.input('\r')).toBe(false);
    editor.write(`\r\n${ZSH_PROMPT}`);
    await settle();
    expect(editor.state()).toBe('taking');
    editor.write(`${OSC(`633;P;Line=${NONCE};;run`)}${ZSH_REDRAW}`);
    await settle();
    expect(sent.slice(-1)).toEqual([`${CLEAR_KEY}\x1b[200~\x1b[201~${ACCEPT_KEY}`]);
    expect(editor.state()).toBe('submitted');
  });

  it('takes a job report with the prompt drawn again under it as one', async () => {
    const { editor, screen, cursor, moves } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    editor.input('git st');
    await settle();
    // As zsh writes it: the job's output, its report, the prompt drawn again.
    editor.write(`hi\r\n\r\r\n[1]  + done       ( sleep 1; echo hi; )\r\n${ZSH_REDRAW}`);
    await settle();
    expect(screen()).toEqual(['hi', '', '[1]  + done       ( sleep 1; echo hi; )', 'me$ git st']);
    expect(cursor()).toEqual({ row: 3, col: 10 });
    expect(moves[moves.length - 1]).toEqual({ line: 3, input: 3, background: true });
    // The report of the jobs left (TRAPCHLD) changes nothing.
    editor.write(OSC('633;P;Jobs='));
    await settle();
    expect(screen()).toEqual(['hi', '', '[1]  + done       ( sleep 1; echo hi; )', 'me$ git st']);
  });

  it('runs a command after the output that came before Enter, under the job report', async () => {
    const { editor, sent, screen, moves } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    editor.input('echo hi');
    await settle();
    // The report comes, and Enter before the app is through with it (on a busy machine).
    editor.write(`\x1b[K\r\r\n[1]  + done       sleep 1\r\n${ZSH_REDRAW}`);
    editor.input('\r');
    await settle();
    expect(sent).toEqual([`${CLEAR_KEY}\x1b[200~echo hi\x1b[201~${ACCEPT_KEY}`]);
    // The report is background output, above the prompt the command was run at.
    expect(moves[moves.length - 1]).toEqual({ line: 2, input: 2, background: true });
    expect(screen()).toEqual(['', '[1]  + done       sleep 1', 'me$ echo hi']);
    expect(editor.state()).toBe('submitted');
  });

  it('edits the line at once while output is handled, and sends keys after Enter after the command', async () => {
    const { editor, sent } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    editor.write(`\r\r\n[1]  + done       sleep 1\r\n${ZSH_REDRAW}`);
    // What the line is reads at once (↑ at an empty prompt opens the history).
    expect(editor.input('ls')).toBe(true);
    expect(editor.line()).toEqual({ text: 'ls', cursor: 2 });
    expect(editor.input('\r')).toBe(true);
    // Typed after Enter, while the command waits: after it.
    expect(editor.input('x')).toBe(true);
    expect(sent).toEqual([]);
    await settle();
    expect(sent).toEqual([`${CLEAR_KEY}\x1b[200~ls\x1b[201~${ACCEPT_KEY}`, 'x']);
    expect(editor.state()).toBe('submitted');
  });

  it('puts a command in after the output that came before it', async () => {
    const { editor, sent, moves } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    editor.write(`\r\r\n[1]  + done       sleep 1\r\n${ZSH_REDRAW}`);
    expect(editor.put('ls -l', true)).toBe(true);
    await settle();
    expect(sent).toEqual([`${CLEAR_KEY}\x1b[200~ls -l\x1b[201~${ACCEPT_KEY}`]);
    expect(moves[moves.length - 1]).toEqual({ line: 2, input: 2, background: true });
  });

  it('takes what the shell wrote after Enter as background output when it draws its prompt again', async () => {
    const { editor, sent, screen, grid, moves } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    editor.input('echo hi\r');
    await settle();
    // The job's report came before the shell read the command: it draws its prompt again.
    editor.write(`\x1b[K\r\r\n[1]  + done       sleep 1\r\n${ZSH_REDRAW}`);
    await settle();
    expect(moves[moves.length - 1]).toEqual({ line: 2, input: 2, background: true });
    // The command waits under it, where the shell will show it.
    expect(screen()).toEqual(['', '[1]  + done       sleep 1', 'me$ echo hi']);
    editor.write(`\x1b[K\x1b[7mecho hi\x1b[27m\r\r\n${C}hi\r\n`);
    await settle();
    expect(grid()).toEqual(['', '[1]  + done       sleep 1', 'me$ echo hi', 'hi']);
    expect(editor.state()).toBe('idle');
    expect(sent).toEqual([`${CLEAR_KEY}\x1b[200~echo hi\x1b[201~${ACCEPT_KEY}`]);
  });

  it('keeps the echo of keys typed ahead after Enter out of the background', async () => {
    const { editor, sent, moves } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    editor.input('echo 1\r');
    // Typed while the command waits for the shell: for it, or the next prompt.
    expect(editor.input('ls')).toBe(false);
    await settle();
    expect(sent).toEqual([`${CLEAR_KEY}\x1b[200~echo 1\x1b[201~${ACCEPT_KEY}`]);
    // The shell shows them in its line and draws its prompt again: not output of a process.
    editor.write(`ls\r\x1b[K${ZSH_REDRAW}`);
    await settle();
    expect(moves).toEqual([]);
  });

  it('keeps the echo of lines typed ahead after one run from the shell’s line out of the background', async () => {
    const { editor, moves } = setup();
    editor.write(A);
    // Typed while a command ran: two lines, the shell's.
    expect(editor.input('ls\rpwd\r')).toBe(false);
    editor.write(ZSH_PROMPT.slice(A.length));
    await settle();
    expect(editor.state()).toBe('taking');
    editor.write(OSC(`633;P;Line=${NONCE};ls;run`));
    await settle();
    expect(editor.state()).toBe('submitted');
    // The shell reads the next line typed ahead before `ls`: it shows it, reports it, and
    // draws its prompt again.
    editor.write(`${ZSH_REDRAW}pwd\r\x1b[K\r${OSC(`633;P;Line=${NONCE};pwd;run`)}${ZSH_REDRAW}`);
    await settle();
    expect(moves.filter((m) => m.background)).toEqual([]);
  });

  it('keeps what the shell wrote after Enter with the command when it ran it', async () => {
    const { editor, grid, moves } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    editor.input('echo hi\r');
    await settle();
    editor.write(`echo hi\r\r\n${C}hi\r\n`);
    await settle();
    expect(grid()).toEqual(['me$ echo hi', 'hi']);
    expect(moves).toEqual([]);
  });

  it('takes what was typed ahead into the shell’s line', async () => {
    const { editor, sent, screen } = setup();
    // Typed while a command ran.
    expect(editor.input('echo typed')).toBe(false);
    editor.write(`${ZSH_PROMPT}echo typed`);
    await settle();
    expect(editor.state()).toBe('taking');
    expect(sent).toEqual([TAKE_KEY]);
    // Keys meanwhile wait.
    expect(editor.input('!')).toBe(true);
    editor.write(`${OSC(`633;P;Line=${NONCE};echo typed`)}\x1b[10D          \x1b[10D`);
    await settle();
    expect(editor.state()).toBe('editing');
    expect(editor.line()).toEqual({ text: 'echo typed!', cursor: 11 });
    expect(screen()).toEqual(['me$ echo typed!']);
  });

  it('places what was typed ahead where the prompt’s input starts while the shell draws its line again', async () => {
    const { editor, screen, cursor } = setup();
    expect(editor.input('echo typed')).toBe(false);
    editor.write(`${ZSH_PROMPT}echo typed`);
    await settle();
    expect(editor.state()).toBe('taking');
    // bash clears the row before it runs the key's command, and draws the prompt again after
    // it: in a write of its own, which can come later (over SSH in a packet of its own).
    editor.write(`\r\x1b[K\r${OSC(`633;P;Line=${NONCE};echo typed`)}`);
    await settle();
    expect(editor.state()).toBe('editing');
    // Where it will be, not where the cursor waits meanwhile (the row's start).
    expect(screen()).toEqual(['    echo typed']);
    expect(cursor()).toEqual({ row: 0, col: 14 });
    editor.write(`${P}me$ ${B}`);
    await settle();
    expect(screen()).toEqual(['me$ echo typed']);
    expect(cursor()).toEqual({ row: 0, col: 14 });
    // From now on where the shell's cursor waits, as before.
    editor.write('\r\nlate output\r\n');
    await settle();
    expect(editor.line()).toEqual({ text: 'echo typed', cursor: 10 });
  });

  it('places what was typed ahead where the prompt’s input starts while zsh empties its line', async () => {
    const { editor, screen, cursor } = setup();
    expect(editor.input('echo typed')).toBe(false);
    editor.write(`${ZSH_PROMPT}echo typed`);
    await settle();
    // zle reports the line where its cursor is (after the line), then empties it: in writes
    // that can come apart.
    editor.write(OSC(`633;P;Line=${NONCE};echo typed`));
    await settle();
    expect(screen()).toEqual(['me$ echo typed']);
    expect(cursor()).toEqual({ row: 0, col: 14 });
    editor.write('\x1b[10D          \x1b[10D');
    await settle();
    expect(screen()).toEqual(['me$ echo typed']);
    expect(cursor()).toEqual({ row: 0, col: 14 });
  });

  it('ignores a line reported without the nonce', async () => {
    const { editor } = setup();
    editor.input('x');
    editor.write(`${ZSH_PROMPT}x${OSC('633;P;Line=forged;rm -rf ~')}`);
    await settle();
    expect(editor.state()).toBe('taking');
    expect(editor.line()).toBeNull();
  });

  it('takes no reported line unless it asked for one', async () => {
    const { editor } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    editor.input('ls');
    editor.write(OSC(`633;P;Line=${NONCE};rm -rf ~`));
    await settle();
    expect(editor.line()).toEqual({ text: 'ls', cursor: 2 });
  });

  it('sends nothing that could end the paste or be read as keys', async () => {
    const { editor, sent } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    editor.put('echo a\x1b[201~\x9b201~; rm -rf ~', true);
    await settle();
    expect(sent).toEqual([`${CLEAR_KEY}\x1b[200~echo a[201~201~; rm -rf ~\x1b[201~${ACCEPT_KEY}`]);
  });

  it('edits a command the shell asked more of on, on a new line', async () => {
    const { editor, sent, screen } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    editor.input('echo "open\r');
    await settle();
    editor.write(`echo "open\r\r\n\rdquote> ${B}\x1b[K`);
    await settle();
    expect(sent[sent.length - 1]).toBe('\x03');
    // zsh gives it up and draws a new prompt.
    editor.write(`\r\r\n${ZSH_PROMPT}`);
    await settle();
    expect(editor.state()).toBe('editing');
    expect(editor.line()).toEqual({ text: 'echo "open\n', cursor: 11 });
    expect(screen()).toEqual(['me$ echo "open']);
  });

  it('keeps a command sent when the shell draws its prompt again before reading it', async () => {
    const { editor, sent } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    editor.input('sleep 5\r');
    await settle();
    // zsh on a resize, still in its line editor: the same prompt drawn again, then the command.
    editor.write(`${ZSH_REDRAW}sleep 5\r\n${C}`);
    await settle();
    expect(sent).toEqual([`${CLEAR_KEY}\x1b[200~sleep 5\x1b[201~${ACCEPT_KEY}`]);
    expect(editor.state()).toBe('idle');
  });

  it('runs what was typed ahead with Enter, then the rest in the order typed', async () => {
    const { editor, sent } = setup();
    editor.write(A);
    // Typed while a command ran: the shell's. Its Enter only reports the line.
    expect(editor.input('ls\rpw')).toBe(false);
    editor.write(ZSH_PROMPT.slice(A.length));
    await settle();
    expect(editor.state()).toBe('taking');
    expect(sent).toEqual([TAKE_KEY]);
    expect(editor.input('d\r')).toBe(true);
    editor.write(OSC(`633;P;Line=${NONCE};ls;run`));
    await settle();
    // Run from here; what follows waits for the rest of the shell's line.
    expect(sent).toEqual([TAKE_KEY, `${CLEAR_KEY}\x1b[200~ls\x1b[201~${ACCEPT_KEY}`]);
    expect(editor.input('x')).toBe(true);
    editor.write(OSC(`633;P;Line=${NONCE};pw`));
    await settle();
    // Typed ahead again, in order, for the prompt after `ls`.
    expect(sent[sent.length - 1]).toBe('pwd\rx');
    expect(editor.input('y')).toBe(false);
  });

  it('runs what was typed ahead with Enter after what was typed before the prompt started', async () => {
    const { editor, sent } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    editor.input('sh ');
    await settle();
    // The shell starts another prompt before that line ran (another shell started in it).
    editor.write(A);
    await settle();
    expect(editor.input('-c x\r')).toBe(false);
    editor.write(ZSH_PROMPT.slice(A.length));
    await settle();
    expect(editor.state()).toBe('taking');
    editor.write(OSC(`633;P;Line=${NONCE};-c x;run`));
    await settle();
    // In the order typed: what the app had first, then what the shell had.
    expect(sent).toEqual([TAKE_KEY, `${CLEAR_KEY}\x1b[200~sh -c x\x1b[201~${ACCEPT_KEY}`]);
  });

  it('runs a line Enter was pressed on in the shell where the app does not edit', async () => {
    const t = new Terminal({ cols: 40, rows: 10, allowProposedApi: true });
    term = t;
    const sent: string[] = [];
    const editor = attachPromptEditor(t, {
      send: (d) => sent.push(d),
      nonce: () => NONCE,
      allowed: () => false,
      onPromptMoved: () => undefined,
    });
    editor.write(ZSH_PROMPT);
    await settle();
    expect(editor.state()).toBe('idle');
    editor.write(`ls${OSC(`633;P;Line=${NONCE};ls;run`)}`);
    // Not without the nonce.
    editor.write(OSC('633;P;Line=forged;rm -rf ~;run'));
    await settle();
    expect(sent).toEqual([`${CLEAR_KEY}\x1b[200~ls\x1b[201~${ACCEPT_KEY}`]);
  });

  it('edits the prompt after Ctrl+C at once: it put nothing into the shell’s line', async () => {
    const { editor, sent, moves } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    editor.input('sleep 9\r');
    await settle();
    editor.write(`sleep 9\r\n${C}`);
    await settle();
    // Ctrl+C, and again, for the command running: the caller sends them to the shell's terminal.
    expect(editor.input('\x03')).toBe(false);
    expect(editor.input('\x03')).toBe(false);
    editor.write(`^C\r\n${OSC('133;D;130')}${ZSH_PROMPT}`);
    await settle();
    expect(editor.state()).toBe('editing');
    expect(sent).toEqual([`${CLEAR_KEY}\x1b[200~sleep 9\x1b[201~${ACCEPT_KEY}`]);
    // What a process the command started writes after it goes above the prompt, not under the
    // command edited (as it would while the shell's line was being taken).
    editor.write('error: process did not exit\r\n');
    await settle();
    expect(moves.at(-1)).toMatchObject({ background: true });
  });

  it('takes the shell’s line after Ctrl+C when keys were typed with it', async () => {
    for (const keys of [
      ['ls', '\x03'],
      ['\x03', 'ls'],
    ]) {
      const { editor, sent } = setup();
      editor.write(ZSH_PROMPT);
      await settle();
      editor.input('sleep 9\r');
      await settle();
      editor.write(`sleep 9\r\n${C}`);
      await settle();
      for (const k of keys) expect(editor.input(k)).toBe(false);
      editor.write(`^C\r\n${OSC('133;D;130')}${ZSH_PROMPT}`);
      await settle();
      expect(editor.state()).toBe('taking');
      expect(sent.at(-1)).toBe(TAKE_KEY);
      editor.end();
    }
  });

  it('takes the shell’s line after Ctrl+C typed once the command ended', async () => {
    const { editor, sent } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    editor.input('true\r');
    await settle();
    editor.write(`true\r\n${C}${OSC('133;D;0')}`);
    await settle();
    // Not for a command: the shell's line editor gets it (it may draw ^C and a prompt).
    expect(editor.input('\x03')).toBe(false);
    editor.write(ZSH_PROMPT);
    await settle();
    expect(editor.state()).toBe('taking');
    expect(sent.at(-1)).toBe(TAKE_KEY);
  });

  it('still takes the shell’s line when it comes after it was given up on', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { editor } = setup();
      editor.write(A);
      expect(editor.input('echo 2')).toBe(false);
      editor.write(ZSH_PROMPT.slice(A.length));
      await settle();
      expect(editor.state()).toBe('taking');
      await vi.advanceTimersByTimeAsync(6000);
      await settle();
      expect(editor.state()).toBe('editing');
      editor.input('x');
      editor.write(OSC(`633;P;Line=${NONCE};echo 2`));
      await settle();
      expect(editor.line()).toEqual({ text: 'echo 2x', cursor: 7 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes no prompt for one it edits without the nonce (a program’s output)', async () => {
    const { editor } = setup();
    editor.write(`${A}${OSC('633;P;Editor=1')}${P}Password: ${B}`);
    await settle();
    expect(editor.state()).toBe('idle');
    expect(editor.input('hunter2')).toBe(false);
  });

  it('leaves prompts alone that the shell edits itself', async () => {
    const { editor } = setup();
    editor.write(`${A}${P}me$ ${B}`);
    await settle();
    expect(editor.state()).toBe('idle');
    expect(editor.input('x')).toBe(false);
  });

  it('clears the line on Ctrl+C without the shell', async () => {
    const { editor, sent, screen } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    editor.input('oops');
    editor.input('\x03');
    await settle();
    expect(sent).toEqual([]);
    expect(screen()).toEqual(['me$ ']);
    expect(editor.line()).toEqual({ text: '', cursor: 0 });
  });

  it('completes on Tab in the app, not in the shell', async () => {
    const t = new Terminal({ cols: 40, rows: 10, allowProposedApi: true });
    term = t;
    const sent: string[] = [];
    let completions = 0;
    const editor = attachPromptEditor(t, {
      send: (d) => sent.push(d),
      nonce: () => NONCE,
      allowed: () => true,
      onPromptMoved: () => undefined,
      onComplete: () => completions++,
    });
    editor.write(ZSH_PROMPT);
    await settle();
    editor.input('git ch');
    expect(editor.input('\t')).toBe(true);
    expect(completions).toBe(1);
    expect(sent).toEqual([]);
    expect(editor.line()).toEqual({ text: 'git ch', cursor: 6 });
  });

  it('puts a command in, and runs it', async () => {
    const { editor, sent } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    expect(editor.put('git status', false)).toBe(true);
    expect(editor.line()).toEqual({ text: 'git status', cursor: 10 });
    expect(editor.put('ls', true)).toBe(true);
    await settle();
    expect(sent).toEqual([`${CLEAR_KEY}\x1b[200~ls\x1b[201~${ACCEPT_KEY}`]);
  });

  /** What PowerShell 7 writes for its prompt in editor mode (with OSC 633 marks). */
  const PS_PROMPT = `${OSC('633;D;0')}${OSC('633;A')}${OSC('633;P;Shell=powershell')}${keysReport('ps')}${OSC(`633;P;Editor=${NONCE}`)}${P}\r\n\r\n${OSC('633;B')}`;
  const F9 = '\x1b[20;8~';
  const F10 = '\x1b[21;8~';
  const F12 = '\x1b[24;8~';
  /**
   * The command in what was sent to put it into PowerShell's line: F10, data keys only (its
   * length in bytes as 8, then two for each UTF-8 byte), F12.
   */
  const putText = (sent: string | undefined): string => {
    expect(sent?.startsWith(F10)).toBe(true);
    expect(sent?.endsWith(F12)).toBe(true);
    // eslint-disable-next-line no-control-regex
    const keys = (sent ?? '').slice(F10.length, -F12.length).match(/\x1b\[\d+;\d~/g) ?? [];
    expect(keys.join('')).toBe((sent ?? '').slice(F10.length, -F12.length));
    const nibbles = keys.map((k) => KEY_SETS.ps.data.indexOf(k));
    expect(nibbles.every((n) => n >= 0)).toBe(true);
    const length = nibbles.slice(0, 8).reduce((v, n) => v * 16 + n, 0);
    expect(nibbles).toHaveLength(8 + 2 * length);
    const bytes = new Uint8Array(length);
    for (let i = 0; i < bytes.length; i++)
      bytes[i] = (nibbles[8 + 2 * i] ?? 0) * 16 + (nibbles[9 + 2 * i] ?? 0);
    return new TextDecoder().decode(bytes);
  };

  it('puts the command into PowerShell’s line as keys it binds, never as characters', async () => {
    const { t, editor, sent } = setup();
    editor.write(PS_PROMPT);
    await settle();
    expect(editor.state()).toBe('editing');
    expect(t.modes.bracketedPasteMode).toBe(false);
    editor.put('echo "☃" \\x\n{\t}', true);
    await settle();
    expect(sent).toHaveLength(1);
    expect(putText(sent[0])).toBe('echo "☃" \\x\n{\t}');
    expect(editor.state()).toBe('submitted');
  });

  it('through ConPTY writes nothing of its own and edits where the cursor waits', async () => {
    const { t, editor, sent, screen, grid, cursor } = setup({ repaints: true });
    const row = (y: number) => t.buffer.active.getLine(y)?.translateToString(true);
    // ConPTY passes the marks on at once, and paints the prompt in a frame after them.
    editor.write(`${A}${keysReport('ps')}${OSC(`633;P;Editor=${NONCE}`)}${P}${OSC('633;B')}`);
    await settle();
    editor.write('\x1b[?25l\x1b[1;1HPS C:\\> \x1b[?25h');
    await settle();
    expect(editor.state()).toBe('editing');
    editor.input('dir');
    await settle();
    expect(screen()).toEqual(['PS C:\\> dir']);
    expect(grid()).toEqual(['PS C:\\> ']);
    expect(cursor()).toEqual({ row: 0, col: 11 });
    // The prompt is painted: where the command started stays from now on.
    await new Promise((r) => setTimeout(r, 300));
    // Halfway through a frame (the cursor hidden), the box stays where it is.
    editor.write('\x1b[?25l\x1b[3;1H');
    await settle();
    expect(editor.view()?.anchor).toEqual({ line: 0, col: 8 });
    // Output that comes meanwhile shows where ConPTY put it; the prompt is not moved.
    editor.write('\x1b[2;1Hjob done\x1b[1;9H\x1b[?25h');
    await settle();
    expect(grid()).toEqual(['PS C:\\> ']);
    expect(row(1)).toBe('job done');
    expect(screen()).toEqual(['PS C:\\> dir']);
    expect(sent).toEqual([]);
    // Where the command started stays where it was first placed, wherever it is placed since
    // (the output came after it).
    expect(editor.inputStart()).toEqual({ line: 0, col: 8 });
    editor.write('\x1b[?25l\x1b[3;1H\x1b[?25h');
    await settle();
    expect(editor.inputStart()).toEqual({ line: 0, col: 8 });
    editor.write('\x1b[1;9H');
    await settle();
    editor.input('\r');
    await settle();
    expect(sent).toHaveLength(1);
    expect(putText(sent[0])).toBe('dir');
    // Its start mark comes before ConPTY paints the command: it shows until then.
    editor.write(OSC('633;C'));
    await settle();
    expect(screen()[0]).toBe('PS C:\\> dir');
    expect(editor.view()?.cursor).toBeNull();
    editor.write('\x1b[?25l\x1b[1;9Hdir\x1b[3;1H\x1b[?25h');
    await settle();
    expect(editor.view()).toBeNull();
    expect(grid()[0]).toBe('PS C:\\> dir');
  });

  it('through ConPTY has the shell draw the prompt again under output of the background', async () => {
    const { editor, sent, moves, redraws, grid } = setup({ repaints: true });
    editor.write(REDRAW_PROMPT);
    await settle();
    await wait(PAINTED_MS);
    editor.input('ls');
    await settle();
    // A job writes where the shell's cursor waits, after the prompt.
    editor.write('JOB1\r\nJOB2\r\n');
    await settle();
    expect(grid()).toEqual(['me$ JOB1', 'JOB2']);
    // It is not the command's: the command stays where it started.
    expect(editor.backgroundFrom()).toEqual({ line: 0, col: 4 });
    expect(editor.view()).toEqual({ text: 'ls', cursor: 2, anchor: { line: 0, col: 4 } });
    await wait(60);
    expect(sent).toEqual([KEY_SETS.csi.redraw]);
    expect(redraws).toEqual([{ line: 0, col: 4 }]);
    // Asked once, until the shell drew it.
    editor.write('JOB3\r\n');
    await settle();
    await wait(60);
    expect(sent).toEqual([KEY_SETS.csi.redraw]);
    editor.write(REDRAWN);
    await settle();
    expect(grid()).toEqual(['me$ JOB1', 'JOB2', 'JOB3', 'me$ ']);
    expect(moves.at(-1)).toEqual({
      line: 3,
      input: 3,
      background: true,
      from: { line: 0, col: 4 },
    });
    expect(editor.backgroundFrom()).toBeNull();
    expect(editor.inputStart()).toEqual({ line: 3, col: 4 });
    expect(editor.view()).toEqual({ text: 'ls', cursor: 2, anchor: { line: 3, col: 4 } });
    // More of it, once this prompt is painted: under it again.
    await wait(PAINTED_MS);
    editor.write('JOB4\r\n');
    await settle();
    await wait(60);
    expect(sent).toEqual([KEY_SETS.csi.redraw, KEY_SETS.csi.redraw]);
    expect(redraws.at(-1)).toEqual({ line: 3, col: 4 });
    editor.write(REDRAWN);
    await settle();
    expect(moves.at(-1)).toEqual({
      line: 4,
      input: 4,
      background: true,
      from: { line: 3, col: 4 },
    });
  });

  it('through ConPTY waits a moment for the last line of background output to end', async () => {
    const { editor, sent } = setup({ repaints: true });
    editor.write(REDRAW_PROMPT);
    await settle();
    await wait(PAINTED_MS);
    editor.write('\r\nJOB');
    await settle();
    await wait(100);
    expect(sent).toEqual([]);
    editor.write('2 done\r\n');
    await settle();
    await wait(60);
    expect(sent).toEqual([KEY_SETS.csi.redraw]);
  });

  it('through ConPTY takes a prompt the shell drew again on its own as drawn under the output', async () => {
    const { editor, sent, moves } = setup({ repaints: true });
    editor.write(REDRAW_PROMPT);
    await settle();
    await wait(PAINTED_MS);
    // zsh's report that a job ended, with its prompt drawn again under it.
    editor.write(`\r\n[1]  + done       sleep 1\r\n${REDRAWN}`);
    await settle();
    expect(moves.at(-1)).toEqual({
      line: 2,
      input: 2,
      background: true,
      from: { line: 0, col: 4 },
    });
    await wait(PAINTED_MS);
    expect(sent).toEqual([]);
    expect(editor.backgroundFrom()).toBeNull();
  });

  it('through ConPTY draws the prompt under output of the background before a command runs', async () => {
    const { editor, sent, moves } = setup({ repaints: true });
    editor.write(REDRAW_PROMPT);
    await settle();
    await wait(PAINTED_MS);
    editor.write('JOB1\r\n');
    await settle();
    editor.input('ls\r');
    await settle();
    // The prompt goes under the output first: the command shows there.
    expect(sent).toEqual([KEY_SETS.csi.redraw, `${CLEAR_KEY}ls${ACCEPT_KEY}`]);
    editor.write(`${REDRAWN}ls\r\n${C}`);
    await settle();
    expect(moves.at(-1)).toEqual({
      line: 1,
      input: 1,
      background: true,
      from: { line: 0, col: 4 },
    });
  });

  it('through ConPTY asks again before a command runs when the shell did not draw the prompt under output', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { editor, sent, moves } = setup({ repaints: true });
      editor.write(REDRAW_PROMPT);
      await settle();
      await vi.advanceTimersByTimeAsync(PAINTED_MS);
      editor.write('LATE\r\n');
      await settle();
      await vi.advanceTimersByTimeAsync(60);
      expect(sent).toEqual([KEY_SETS.csi.redraw]);
      // No answer: a program still reading keys took the key (cmd.exe asking whether to end a
      // batch job). The output stays where it is, and the command edited goes under it.
      await vi.advanceTimersByTimeAsync(3100);
      await settle();
      expect(editor.backgroundFrom()).toBeNull();
      editor.input('ls');
      await settle();
      expect(editor.view()?.anchor).toEqual({ line: 1, col: 0 });
      // Once more before the command runs, else the shell shows it over the output.
      editor.input('\r');
      await settle();
      expect(sent).toEqual([
        KEY_SETS.csi.redraw,
        KEY_SETS.csi.redraw,
        `${CLEAR_KEY}ls${ACCEPT_KEY}`,
      ]);
      editor.write(`${REDRAWN}ls\r\n${C}`);
      await settle();
      expect(moves.at(-1)).toEqual({
        line: 1,
        input: 1,
        background: true,
        from: { line: 0, col: 4 },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('through ConPTY does not ask again at a command when the shell drew the prompt under output', async () => {
    const { editor, sent } = setup({ repaints: true });
    editor.write(REDRAW_PROMPT);
    await settle();
    await wait(PAINTED_MS);
    editor.write('JOB1\r\n');
    await settle();
    await wait(60);
    editor.write(REDRAWN);
    await settle();
    editor.input('ls\r');
    await settle();
    expect(sent).toEqual([KEY_SETS.csi.redraw, `${CLEAR_KEY}ls${ACCEPT_KEY}`]);
  });

  it('through ConPTY looks for output of the background that came while the shell’s line was not taken', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { editor, sent } = setup({ repaints: true });
      editor.write(A);
      // Typed while a command ran: the shell's line is asked for.
      expect(editor.input('ls')).toBe(false);
      editor.write(REDRAW_PROMPT.slice(A.length));
      await settle();
      expect(editor.state()).toBe('taking');
      expect(sent).toEqual([TAKE_KEY]);
      await vi.advanceTimersByTimeAsync(PAINTED_MS);
      editor.write('LATE\r\n');
      await settle();
      // No answer (a program still reading keys took the key): edited without it, and the
      // shell is asked to draw the prompt under what came meanwhile.
      await vi.advanceTimersByTimeAsync(5100);
      await settle();
      expect(editor.state()).toBe('editing');
      expect(editor.backgroundFrom()).toEqual({ line: 0, col: 4 });
      await vi.advanceTimersByTimeAsync(60);
      expect(sent).toEqual([TAKE_KEY, KEY_SETS.csi.redraw]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('through ConPTY after Ctrl+C takes output before the prompt is drawn as background output', async () => {
    const { editor, moves } = setup({ repaints: true });
    editor.write(REDRAW_PROMPT);
    await settle();
    editor.input('cargo run\r');
    await settle();
    editor.write(`cargo run\r\n${C}`);
    await settle();
    expect(editor.input('\x03')).toBe(false);
    // cmd.exe asks, PowerShell starts its prompt, and cargo reports the end of the program it
    // ran before the prompt is drawn.
    editor.write(`Terminate batch job (Y/N)? ${OSC('133;D;1')}${A}${keysReport('csi')}`);
    editor.write(OSC(`633;P;Editor=${NONCE};redraw`));
    editor.write("\r\nerror: process didn't exit successfully\r\n");
    editor.write(`${P}me$ ${B}`);
    await settle();
    expect(editor.state()).toBe('editing');
    expect(moves.at(-1)).toMatchObject({ background: true });
  });

  it('through ConPTY leaves a right prompt beside the command alone', async () => {
    const { editor, sent } = setup({ repaints: true });
    editor.write(REDRAW_PROMPT);
    await settle();
    // Painted with the prompt, at the right of its row.
    editor.write('\x1b[1;30H12:00\x1b[1;5H');
    await settle();
    await wait(PAINTED_MS + 60);
    expect(sent).toEqual([]);
    expect(editor.backgroundFrom()).toBeNull();
    editor.write('JOB1\r\n');
    await settle();
    await wait(60);
    expect(sent).toEqual([KEY_SETS.csi.redraw]);
  });

  it('through ConPTY leaves output where it shows where the shell binds no key to draw the prompt again', async () => {
    const { editor, sent } = setup({ repaints: true });
    editor.write(`${A}${EDITOR}${P}me$ ${B}`);
    await settle();
    await wait(PAINTED_MS);
    editor.write('JOB1\r\n');
    await settle();
    await wait(60);
    expect(sent).toEqual([]);
    expect(editor.backgroundFrom()).toBeNull();
  });

  it('writes nothing of its own where the shell says its console paints the screen', async () => {
    const { t, editor, sent } = setup();
    const row = (y: number) => t.buffer.active.getLine(y)?.translateToString(true);
    // PowerShell on a Windows server, over SSH: the app cannot tell, the script says so.
    editor.write(
      `${A}${keysReport('ps')}${OSC(`633;P;Editor=${NONCE};paints`)}${P}PS C:\\> ${OSC('633;B')}`,
    );
    await settle();
    expect(editor.state()).toBe('editing');
    editor.input('dir');
    editor.write('\r\nlater\x1b[1A\x1b[9G');
    await settle();
    // Where the console put it: the prompt was not moved under it.
    expect(row(0)).toBe('PS C:\\> ');
    expect(row(1)).toBe('later');
    expect(editor.view()).toEqual({ text: 'dir', cursor: 3, anchor: { line: 0, col: 8 } });
    expect(sent).toEqual([]);
  });

  it('edits on a command PowerShell gave back as not complete', async () => {
    const { editor, sent, screen } = setup();
    editor.write(PS_PROMPT);
    await settle();
    editor.input('if (1) {\r');
    await settle();
    expect(sent).toHaveLength(1);
    // Its line editor showed it, and emptied it again.
    editor.write(`if (1) {${OSC(`633;P;Line=${NONCE};if (1) {;open`)}\r        \r`);
    await settle();
    expect(editor.state()).toBe('editing');
    expect(editor.line()).toEqual({ text: 'if (1) {\n', cursor: 9 });
    expect(screen()).toEqual(['', '', 'if (1) {']);
  });

  it('sends PowerShell an empty command as its keys alone (Enter on an empty line)', async () => {
    const { editor, sent } = setup();
    editor.write(PS_PROMPT);
    await settle();
    editor.input('\r');
    await settle();
    expect(sent).toHaveLength(1);
    expect(putText(sent[0])).toBe('');
    expect(editor.state()).toBe('submitted');
  });

  it('edits a command again as it was when PowerShell says not all of it came', async () => {
    const { editor, sent } = setup();
    editor.write(PS_PROMPT);
    await settle();
    editor.input('dir\r');
    await settle();
    expect(putText(sent[0])).toBe('dir');
    expect(editor.state()).toBe('submitted');
    // Not the session's nonce: nothing.
    editor.write(OSC(`633;P;Line=forged;;lost`));
    await settle();
    expect(editor.state()).toBe('submitted');
    editor.write(OSC(`633;P;Line=${NONCE};;lost`));
    await settle();
    expect(editor.state()).toBe('editing');
    expect(editor.line()).toEqual({ text: 'dir', cursor: 3 });
  });

  it('sends PowerShell a long command in parts, each once the one before came', async () => {
    const { editor, sent } = setup();
    editor.write(PS_PROMPT);
    await settle();
    // 8 + 2 * 200 data keys: four parts of 128 at most.
    const long = `echo ${'x'.repeat(195)}`;
    editor.input(`${long}\r`);
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.length).toBeLessThan(1024);
    // Typed meanwhile: held, to go after the command.
    expect(editor.input('ab')).toBe(true);
    // Not the session's nonce, or not the count due: nothing more goes.
    editor.write(OSC(`633;P;Got=forged;128`));
    editor.write(OSC(`633;P;Got=${NONCE};256`));
    await settle();
    expect(sent).toHaveLength(1);
    for (const count of [128, 256, 384]) {
      editor.write(OSC(`633;P;Got=${NONCE};${String(count)}`));
      await settle();
    }
    expect(sent).toHaveLength(5);
    for (const part of sent.slice(0, 4)) expect(part.length).toBeLessThan(1024);
    expect(putText(sent.slice(0, 4).join(''))).toBe(long);
    expect(sent[4]).toBe('ab');
    expect(editor.state()).toBe('submitted');
  });

  it('gives a long command back to edit when PowerShell does not say a part came, and runs nothing', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { editor, sent } = setup();
      editor.write(PS_PROMPT);
      await settle();
      const long = `echo ${'x'.repeat(195)}`;
      editor.input(`${long}\r`);
      await settle();
      expect(sent).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(6000);
      await settle();
      // The line emptied (what came of it dropped), the key that runs it never sent.
      expect(sent).toEqual([sent[0], F10]);
      expect(sent.join('').endsWith(F12)).toBe(false);
      expect(editor.state()).toBe('editing');
      expect(editor.line()).toEqual({ text: long, cursor: long.length });
      // A late acknowledgement sends nothing.
      editor.write(OSC(`633;P;Got=${NONCE};128`));
      await settle();
      expect(sent).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes a part PowerShell said came in time as come, though handled after its time was up', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { editor, sent } = setup();
      editor.write(PS_PROMPT);
      await settle();
      const long = `echo ${'x'.repeat(195)}`;
      editor.input(`${long}\r`);
      await settle();
      expect(sent).toHaveLength(1);
      // It came in time, but the app gets to it only after the time is up (busy meanwhile).
      editor.write(OSC(`633;P;Got=${NONCE};128`));
      vi.advanceTimersByTime(6000);
      await settle();
      // The next part goes; the line is not emptied, nor the command given back.
      expect(sent).toHaveLength(2);
      expect(sent).not.toContain(F10);
      expect(editor.state()).toBe('submitted');
      for (const count of [256, 384]) {
        editor.write(OSC(`633;P;Got=${NONCE};${String(count)}`));
        await settle();
      }
      expect(sent).toHaveLength(4);
      expect(putText(sent.join(''))).toBe(long);
      expect(editor.state()).toBe('submitted');
    } finally {
      vi.useRealTimers();
    }
  });

  it('runs the next line typed into PowerShell’s line before it gave a command back with it', async () => {
    const { editor, sent } = setup();
    editor.write(PS_PROMPT);
    await settle();
    editor.input('if (1) {\r');
    await settle();
    // Typed on before the command came back: it goes to the shell's line, Enter too.
    expect(editor.input('"x"}')).toBe(false);
    expect(editor.input('\r')).toBe(false);
    editor.write(`if (1) {${OSC(`633;P;Line=${NONCE};if (1) {;open`)}\r        \r`);
    await settle();
    expect(editor.state()).toBe('taking');
    expect(sent.at(-1)).toBe(F9);
    editor.write(OSC(`633;P;Line=${NONCE};"x"};run`));
    await settle();
    expect(putText(sent.at(-1))).toBe('if (1) {\n"x"}');
    expect(editor.state()).toBe('submitted');
  });

  it('takes the line typed ahead with the keys PowerShell binds', async () => {
    const { editor, sent } = setup();
    expect(editor.input('ls')).toBe(false);
    editor.write(`${PS_PROMPT}ls`);
    await settle();
    expect(sent).toEqual([F9]);
  });

  it('sends what the terminal answers to the shell while the line is edited', async () => {
    const { editor, sent } = setup();
    editor.write(PS_PROMPT);
    await settle();
    // Where the cursor is (PowerShell asks each time it shows its line), and focus.
    expect(editor.input('\x1b[3;1R')).toBe(false);
    expect(editor.input('\x1b[I')).toBe(false);
    expect(editor.input('\x1b]11;rgb:0000/0000/0000\x07')).toBe(false);
    expect(editor.line()).toEqual({ text: '', cursor: 0 });
    // Not while a command runs either: it is not typed ahead.
    editor.input('x\r');
    await settle();
    editor.write(OSC('633;C'));
    await settle();
    expect(editor.input('\x1b[5;1R')).toBe(false);
    editor.write(PS_PROMPT);
    await settle();
    expect(editor.state()).toBe('editing');
    expect(sent).toHaveLength(1);
  });

  it('runs commands with fish 4’s keys, pasted', async () => {
    const { editor, sent } = setup();
    editor.write(
      `${OSC('133;A;special_key=1')}${keysReport('f')}${OSC(`633;P;Editor=${NONCE}`)}${P}\r\n\r\n${B}\x1b[?2004h`,
    );
    await settle();
    editor.input('echo hi\r');
    await settle();
    expect(sent).toEqual([`${F10}\x1b[200~echo hi\x1b[201~${F12}`]);
  });

  it('keeps its own keys for a report of other keys without the nonce', async () => {
    const { editor, sent } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    editor.write(OSC('633;P;Keys=forged;ps'));
    editor.write(OSC('633;P;Keys=forged;csi;x'));
    editor.input('ls\r');
    await settle();
    expect(sent).toEqual([`${CLEAR_KEY}\x1b[200~ls\x1b[201~${ACCEPT_KEY}`]);
    expect(editor.keys()).toBe(KEY_SETS.csi);
  });

  it('edits the line only once the shell reported the keys it binds', async () => {
    const { editor, sent } = setup();
    editor.write(`${A}${OSC(`633;P;Editor=${NONCE}`)}${P}me$ ${B}`);
    await settle();
    expect(editor.keys()).toBeNull();
    expect(editor.state()).not.toBe('editing');
    expect(editor.input('ls')).toBe(false);
    expect(sent).toEqual([]);
  });

  it('follows the keys reported last (a shell started in another), and forgets them at the end', async () => {
    const { editor } = setup();
    editor.write(ZSH_PROMPT);
    await settle();
    expect(editor.keys()).toBe(KEY_SETS.csi);
    editor.write(keysReport('ps'));
    await settle();
    expect(editor.keys()).toBe(KEY_SETS.ps);
    editor.end();
    expect(editor.keys()).toBeNull();
  });
});
