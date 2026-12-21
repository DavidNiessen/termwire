// SPDX-License-Identifier: GPL-3.0-or-later
import { Terminal, type IMarker } from '@xterm/xterm';
import { afterEach, describe, expect, it } from 'vitest';

import { attachBlocks, blockAt, type BlockTracker } from './blocks';

// Output of Windows PowerShell 5.1 with the integration script through ConPTY, as recorded
// with a portable-pty probe (100×30).
const A = '\x1b]633;A\x07\x1b]633;P;Shell=powershell\x07\x1b]633;P;Cwd=C:\\\\Users\\\\me\x07';
const PROMPT = `${A}PS C:\\Users\\me> \x1b]633;B\x07`;
const NONCE = '0123456789abcdef0123456789abcdef';
const run = (cmd: string, out: string, reported = cmd, nonce = NONCE) =>
  `\x1b[93m${cmd}\r\n\x1b[?25h\x1b]633;E;${reported};${nonce}\x07\x1b[m\x1b]633;C\x07${out}\x1b]633;D;0\x07${PROMPT}`;
/** ConPTY's repaint of an empty screen: `\x1b[K` on every row, cursor home. */
const blankScreen = (rows: number) =>
  `\x1b[H${Array.from({ length: rows }, () => '\x1b[K').join('\r\n')}\x1b[H`;

let term: Terminal | null = null;
let tracker: BlockTracker | null = null;
/** Commands reported as finished, with their exit status. */
let done: [string, number | null][] = [];

const write = (t: Terminal, data: string) =>
  new Promise<void>((resolve) => {
    t.write(data, resolve);
  });

async function setup(rows = 30) {
  const t = new Terminal({ cols: 100, rows, allowProposedApi: true });
  term = t;
  done = [];
  tracker = attachBlocks(t, {
    enabled: () => true,
    colors: () => ({ ok: '#00ff00', fail: '#ff0000', separator: '#888888' }),
    onFinished: (b) => done.push([b.command, b.exit]),
    nonce: () => NONCE,
  });
  await write(t, PROMPT);
  await write(t, run('echo one', 'one\r\n'));
  await write(t, run('echo two', 'two\r\n'));
  return { t, blocks: tracker };
}

const finished = (b: BlockTracker) => b.blocks().filter((x) => x.command);

afterEach(() => {
  tracker?.dispose();
  term?.dispose();
  tracker = null;
  term = null;
});

describe('command blocks', () => {
  it('tells prompt and command rows from output rows', async () => {
    const { blocks } = await setup();
    // Row 0: prompt + `echo one`, row 1: its output, row 2: prompt + `echo two`, …
    expect([0, 1, 2, 3, 4].map((r) => blocks.isPromptRow(r))).toEqual([
      true,
      false,
      true,
      false,
      true,
    ]);
  });

  it('tracks commands with their decorations', async () => {
    const { blocks } = await setup();
    expect(finished(blocks).map((b) => b.command)).toEqual(['echo one', 'echo two']);
    // The first block starts on the top row, so it has only its badge; the next one also has
    // the divider above its prompt.
    expect(finished(blocks).map((b) => b.decorations.length)).toEqual([1, 2]);
  });

  describe('dividers', () => {
    const dividers = (b: BlockTracker) => b.blocks().map((x) => x.divider !== null);

    it('separates a new prompt from the block before as soon as it appears', async () => {
      const { blocks } = await setup();
      // echo one (top row), echo two, and the prompt being typed at.
      expect(dividers(blocks)).toEqual([false, true, true]);
      const typing = blocks.blocks().at(-1);
      expect(typing?.output).toBeNull();
      expect(typing?.divider).not.toBeNull();
    });

    it('draws one divider for a run of empty prompts', async () => {
      const { t, blocks } = await setup();
      // Enter on an empty line: just a new prompt, no command ran.
      await write(t, `\r\n${PROMPT}`);
      await write(t, `\r\n${PROMPT}`);
      expect(dividers(blocks).slice(-3)).toEqual([true, false, false]);
    });

    it('starts without a divider after the screen was cleared', async () => {
      const { t, blocks } = await setup();
      await write(t, '\x1b[93mclear\r\n\x1b]633;C\x07\x1b[H\x1b[2J\x1b]633;D;0\x07');
      await write(t, PROMPT);
      expect(blocks.blocks().at(-1)?.divider).toBeNull();
    });

    it('tints a failed block instead of colouring its divider', async () => {
      const { t, blocks } = await setup();
      await write(t, run('false', '', 'false').replace('633;D;0', '633;D;1'));
      const failed = finished(blocks).at(-1);
      expect(failed?.exit).toBe(1);
      // Divider, red tint over the block, exit badge.
      expect(failed?.decorations).toHaveLength(3);
      const ok = finished(blocks).at(-2);
      expect(ok?.decorations).toHaveLength(2);
    });
  });

  it('takes reported command lines only with the session nonce', async () => {
    const { t, blocks } = await setup();
    await write(t, run('echo a', '', 'echo shown'));
    await write(t, run('echo b', '', 'rm -rf ~', 'guess'));
    await write(t, run('echo c', '', 'rm -rf ~', ''));
    await write(t, run('echo d', '', 'ls\\x0d rm -rf ~'));
    expect(
      finished(blocks)
        .slice(-4)
        .map((b) => b.command),
    ).toEqual(['echo shown', 'echo b', 'echo c', 'echo d']);
  });

  it('keeps a command with several lines that bash runs line by line in one block', async () => {
    const { t, blocks } = await setup();
    const mark = (cmd: string) => `\x1b]633;E;${cmd};${NONCE}\x07\x1b]633;C\x07`;
    await write(
      t,
      `echo a\r\necho b\r\n${mark('echo a')}a\r\n${mark('echo b')}b\r\n\x1b]633;D;0\x07${PROMPT}`,
    );
    const last = finished(blocks).at(-1);
    expect(last?.command).toBe('echo a\necho b');
    expect(last && blocks.outputOf(last)).toBe('a\nb');
    expect(done.at(-1)).toEqual(['echo a\necho b', 0]);
  });

  it('forgets the blocks Clear-Host / cls cleared through ConPTY', async () => {
    const { t, blocks } = await setup();
    // `cls`: ConPTY repaints the screen empty, clears the scrollback, then the next prompt.
    await write(
      t,
      `\x1b[93mcls\r\n\x1b[?25h\x1b]633;E;cls\x07\x1b[m\x1b]633;C\x07${blankScreen(30)}`,
    );
    await write(t, `\x1b[3J${blankScreen(30)}\x1b]633;D;0\x07${PROMPT}`);
    expect(finished(blocks)).toEqual([]);
    // `cls` itself still finishes (the tab stops showing it as running).
    expect(done.at(-1)).toEqual(['cls', 0]);
    const prompt = blocks.blocks().at(-1);
    expect(prompt?.prompt.line).toBe(t.buffer.active.baseY);
    await write(t, run('echo three', 'three\r\n'));
    expect(finished(blocks).map((b) => b.command)).toEqual(['echo three']);
  });

  it('forgets cleared blocks before the next prompt (clear; sleep)', async () => {
    const { t, blocks } = await setup();
    await write(t, '\x1b[93mclear\r\n\x1b]633;E;clear\x07\x1b]633;C\x07\x1b[H\x1b[2J\x1b[3J');
    expect(finished(blocks)).toEqual([]);
  });

  it('moves the prompt of a redrawn prompt (PSReadLine Ctrl+L) to the top', async () => {
    const { t, blocks } = await setup();
    // ConPTY sends the prompt marks before it moves the cursor home to draw the prompt.
    await write(t, '\x1b[2J');
    await write(t, `${blankScreen(30)}\x1b[7;20H`);
    await write(t, `\x1b]633;D\x07${A}\x1b[HPS C:\\Users\\me> \x1b]633;B\x07`);
    expect(finished(blocks)).toEqual([]);
    await write(t, run('echo four', 'four\r\n'));
    const [b] = finished(blocks);
    expect(b?.command).toBe('echo four');
    expect(b?.prompt.line).toBe(t.buffer.active.baseY);
  });

  it('moves the prompt and its input where ConPTY painted them again', async () => {
    const { t, blocks } = await setup();
    const prompt = t.buffer.active.baseY + t.buffer.active.cursorY;
    // Painted three rows lower after a resize; the command line is read from there.
    await write(t, `\x1b[${String(prompt + 4)};1HPS C:\\Users\\me> `);
    blocks.movePrompt(prompt + 3, prompt + 3);
    await write(t, '\x1b[93mecho moved\r\n\x1b]633;C\x07moved\r\n\x1b]633;D;0\x07');
    const b = finished(blocks).pop();
    expect(b?.command).toBe('echo moved');
    expect(b?.prompt.line).toBe(prompt + 3);
  });

  it('drops blocks whose rows are trimmed from the scrollback', async () => {
    const t = new Terminal({ cols: 40, rows: 5, scrollback: 10, allowProposedApi: true });
    term = t;
    tracker = attachBlocks(t, {
      enabled: () => true,
      colors: () => ({ ok: '#00ff00', fail: '#ff0000', separator: '#888888' }),
    });
    await write(t, PROMPT);
    await write(t, run('echo one', 'one\r\n'));
    expect(finished(tracker)).toHaveLength(1);
    await write(t, run('seq 12', `${Array.from({ length: 12 }, (_, i) => i).join('\r\n')}\r\n`));
    expect(finished(tracker).map((b) => b.command)).toEqual(['seq 12']);
  });
});

describe('the block of a row', () => {
  const marker = (line: number, isDisposed = false) => ({
    prompt: { line, isDisposed } as IMarker,
  });

  it('is the last whose prompt is at or above it, disposed prompts skipped', () => {
    const blocks = [marker(0), marker(5), marker(9, true), marker(12)];
    expect(blockAt(blocks, -1)).toBeNull();
    expect(blockAt(blocks, 0)).toBe(blocks[0]);
    expect(blockAt(blocks, 4)).toBe(blocks[0]);
    expect(blockAt(blocks, 5)).toBe(blocks[1]);
    expect(blockAt(blocks, 11)).toBe(blocks[1]);
    expect(blockAt(blocks, 400)).toBe(blocks[3]);
    expect(blockAt([], 3)).toBeNull();
  });
});
