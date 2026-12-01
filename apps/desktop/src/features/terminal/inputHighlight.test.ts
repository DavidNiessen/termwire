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
    input: () => ({ line, cursor: line.length }),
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
