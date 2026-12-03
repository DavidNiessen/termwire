// SPDX-License-Identifier: GPL-3.0-or-later
import { Terminal, type IDecorationOptions } from '@xterm/xterm';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CommandShape } from '@/lib/ipc';

import type { Autocomplete } from './autocomplete/controller';
import { attachInputHighlight, type InputHighlighter } from './inputHighlight';

const THEME = {
  green: '#00aa00',
  blue: '#0000aa',
  magenta: '#aa00aa',
  cyan: '#00aaaa',
  red: '#aa0000',
  brightBlack: '#555555',
};
const SHAPES: Record<string, CommandShape> = {
  git: { subcommands: { status: { subcommands: {}, valueOptions: [] } }, valueOptions: [] },
};

let term: Terminal | null = null;
let highlighter: InputHighlighter | null = null;

afterEach(() => {
  highlighter?.dispose();
  term?.dispose();
  highlighter = null;
  term = null;
});

/** Paints `line` typed after a `$ ` prompt and returns what was decorated, as text. */
async function paint(
  line: string,
  { marked = true, ai = false }: { marked?: boolean; ai?: boolean } = {},
) {
  const t = new Terminal({ cols: 80, rows: 10, allowProposedApi: true, theme: THEME });
  term = t;
  await new Promise<void>((resolve) => {
    t.write(`$ ${line}`, resolve);
  });
  const ac = {
    phase: () => (marked ? 'input' : 'unknown'),
    inputMark: () => (marked ? { line: 0, col: 2 } : null),
    layout: () => ({ line, cursor: line.length, starts: [{ row: 0, col: 2 }] }),
  } as unknown as Autocomplete;
  const calls: IDecorationOptions[] = [];
  const register = t.registerDecoration.bind(t);
  vi.spyOn(t, 'registerDecoration').mockImplementation((o) => {
    calls.push(o);
    return register(o);
  });
  highlighter = attachInputHighlight(t, {
    enabled: () => true,
    ac,
    known: (c) => c === 'git',
    shapes: (c) => SHAPES[c],
    aiPrompt: () => ai,
  });
  // Enter: paints the finished line synchronously.
  highlighter.freeze();
  return calls.map((c) => {
    const text = line.slice((c.x ?? 0) - 2, (c.x ?? 0) - 2 + (c.width ?? 0));
    return `${text}:${c.foregroundColor ?? 'underline'}`;
  });
}

describe('command line highlighting', () => {
  it('colours the command, subcommand and options from the theme', async () => {
    expect(await paint('git status --short "a b" $HOME')).toEqual([
      `git:${THEME.green}`,
      `status:${THEME.blue}`,
      `--short:${THEME.magenta}`,
      `$HOME:${THEME.cyan}`,
    ]);
  });

  it('underlines an unknown command instead of colouring it', async () => {
    expect(await paint('gti status')).toEqual(['gti:underline']);
  });

  it('marks an AI question by its `#`, never greys it out', async () => {
    expect(await paint('# find large files', { ai: true })).toEqual([`#:${THEME.magenta}`]);
  });

  it('leaves lines alone that the shell did not mark as input', async () => {
    expect(await paint('git status', { marked: false })).toEqual([]);
  });
});

describe('highlighting after the screen changes', () => {
  it('drops the marks of a line that was cleared away', async () => {
    const t = new Terminal({ cols: 80, rows: 10, allowProposedApi: true, theme: THEME });
    term = t;
    const write = (d: string) =>
      new Promise<void>((resolve) => {
        t.write(d, resolve);
      });
    await write('$ gti status');
    const ac = {
      phase: () => 'input',
      inputMark: () => ({ line: 0, col: 2 }),
      layout: () => ({ line: 'gti status', cursor: 10, starts: [{ row: 0, col: 2 }] }),
    } as unknown as Autocomplete;
    const made: ReturnType<Terminal['registerDecoration']>[] = [];
    const register = t.registerDecoration.bind(t);
    vi.spyOn(t, 'registerDecoration').mockImplementation((o) => {
      const d = register(o);
      made.push(d);
      return d;
    });
    highlighter = attachInputHighlight(t, { enabled: () => true, ac, known: () => false });
    highlighter.freeze();
    expect(made.length).toBe(1);
    // More output keeps the mark: the line still shows the command.
    await write('\r\ngti: command not found\r\n$ ');
    expect(made[0]?.isDisposed).toBe(false);
    // Clearing the screen in place (as PowerShell does through ConPTY) keeps the rows.
    await write('\x1b[H\x1b[2J$ ');
    expect(made[0]?.isDisposed).toBe(true);
  });
});
