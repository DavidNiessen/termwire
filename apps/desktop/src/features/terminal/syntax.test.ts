// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { CommandShape } from '@/lib/ipc';

import { TOKEN_STYLE, tokenizeLine, type LexOptions, type TokenKind } from './syntax';

const KNOWN = new Set(['git', 'ls', 'grep', 'sudo', 'echo', 'cd', 'env', 'wc']);
const known = (c: string) => KNOWN.has(c);

function kinds(line: string, cursor = -1, options: LexOptions = {}): [string, TokenKind][] {
  return tokenizeLine(line, known, cursor, 'posix', options).map((t) => [
    line.slice(t.start, t.end),
    t.kind,
  ]);
}

const leaf: CommandShape = { subcommands: {}, valueOptions: [] };
const SHAPES: Record<string, CommandShape> = {
  git: {
    subcommands: {
      commit: { subcommands: {}, valueOptions: ['-m', '--message'] },
      remote: { subcommands: { add: leaf, remove: leaf }, valueOptions: [] },
      status: leaf,
    },
    valueOptions: ['-C'],
  },
};
const shapes: LexOptions = { shapes: (c) => SHAPES[c] };

describe('command line syntax', () => {
  it('colours commands, options, arguments and pipes', () => {
    expect(kinds('git commit -m "fix: x" | wc -l')).toEqual([
      ['git', 'command'],
      ['commit', 'argument'],
      ['-m', 'option'],
      ['"fix: x"', 'string'],
      ['|', 'operator'],
      ['wc', 'command'],
      ['-l', 'option'],
    ]);
  });

  it('marks unknown commands only once they are typed', () => {
    expect(kinds('gti status')[0]).toEqual(['gti', 'unknownCommand']);
    expect(kinds('gti', 3)[0]).toEqual(['gti', 'command']);
    // No list: nothing is unknown.
    expect(tokenizeLine('gti', () => null)[0]?.kind).toBe('command');
    // Paths are run as they are.
    expect(kinds('./build.sh')[0]).toEqual(['./build.sh', 'command']);
  });

  it('follows wrappers, assignments and separators', () => {
    expect(kinds('FOO=1 sudo -E gti && ls ~/src')).toEqual([
      ['FOO=', 'assignment'],
      ['1', 'argument'],
      ['sudo', 'command'],
      ['-E', 'option'],
      ['gti', 'unknownCommand'],
      ['&&', 'operator'],
      ['ls', 'command'],
      ['~/src', 'path'],
    ]);
  });

  it('finds variables, also inside double quotes', () => {
    expect(kinds('echo "$HOME/x" $USER \'$no\'')).toEqual([
      ['echo', 'command'],
      ['"', 'string'],
      ['$HOME', 'variable'],
      ['/x"', 'string'],
      ['$USER', 'variable'],
      ["'$no'", 'string'],
    ]);
  });

  it('handles keywords, comments and substitutions', () => {
    expect(kinds('if grep -q x f; then echo $(ls); fi # done')).toEqual([
      ['if', 'keyword'],
      ['grep', 'command'],
      ['-q', 'option'],
      ['x', 'argument'],
      ['f', 'argument'],
      [';', 'operator'],
      ['then', 'keyword'],
      ['echo', 'command'],
      ['$(', 'operator'],
      ['ls', 'command'],
      [')', 'operator'],
      [';', 'operator'],
      ['fi', 'keyword'],
      ['# done', 'comment'],
    ]);
    expect(kinds('cmd --out=file.txt > log 2>&1').map(([, k]) => k)).toEqual([
      'unknownCommand',
      'option',
      'argument',
      'operator',
      'argument',
      'operator',
    ]);
  });

  it('reads a command of several lines: continued lines go on, others start a command', () => {
    expect(kinds('git commit \\\n  -m "a\nb" \\\n  --amend\nls # one\nwc', -1, shapes)).toEqual([
      ['git', 'command'],
      ['commit', 'subcommand'],
      ['-m', 'option'],
      ['"a\nb"', 'string'],
      ['--amend', 'option'],
      ['ls', 'command'],
      ['# one', 'comment'],
      ['wc', 'command'],
    ]);
    const ps = (line: string) =>
      tokenizeLine(line, (c) => c === 'gh', -1, 'powerShell').map((t) => [
        line.slice(t.start, t.end),
        t.kind,
      ]);
    // PowerShell continues a line with a backtick (the user's `gh api` command).
    expect(ps("gh api `\n  -f 'names[]=ssh' `\n  -f x")).toEqual([
      ['gh', 'command'],
      ['api', 'argument'],
      ['-f', 'option'],
      ["'names[]=ssh'", 'string'],
      ['-f', 'option'],
      ['x', 'argument'],
    ]);
    expect(ps('gh api\n-f x').map(([, k]) => k)).toEqual([
      'command',
      'argument',
      'unknownCommand',
      'argument',
    ]);
    // cmd with a caret.
    const cmd = 'dir ^\n  /s';
    expect(tokenizeLine(cmd, () => true, -1, 'cmd').map((t) => cmd.slice(t.start, t.end))).toEqual([
      'dir',
      '/s',
    ]);
  });

  it('never throws on odd input', () => {
    for (const line of [
      '"',
      "'",
      '$(',
      '\\',
      '| |',
      '$((1+',
      'a\\',
      '${',
      '((',
      '#',
      '\\\n',
      '\n\n',
      'a\\\n',
    ]) {
      expect(() => tokenizeLine(line, known, line.length)).not.toThrow();
    }
  });
});

describe('subcommands', () => {
  it('colours subcommands from the specs, also nested ones', () => {
    expect(kinds('git remote add origin x', -1, shapes)).toEqual([
      ['git', 'command'],
      ['remote', 'subcommand'],
      ['add', 'subcommand'],
      ['origin', 'argument'],
      ['x', 'argument'],
    ]);
  });

  it('skips the values of options and stops at the first argument', () => {
    expect(kinds('git -C repo commit -m status', -1, shapes)).toEqual([
      ['git', 'command'],
      ['-C', 'option'],
      ['repo', 'argument'],
      ['commit', 'subcommand'],
      ['-m', 'option'],
      ['status', 'argument'],
    ]);
    // `status` after a plain argument is an argument too.
    expect(kinds('git foo status', -1, shapes).map(([, k]) => k)).toEqual([
      'command',
      'argument',
      'argument',
    ]);
  });

  it('keeps looking while a word is still being typed', () => {
    // `sta` may become `status`: it does not end the subcommands yet.
    expect(kinds('git sta', 7, shapes)[1]).toEqual(['sta', 'argument']);
    expect(kinds('git status', 10, shapes)[1]).toEqual(['status', 'subcommand']);
  });

  it('starts over after a pipe and under a wrapper', () => {
    expect(kinds('sudo git status | git commit', -1, shapes).map(([, k]) => k)).toEqual([
      'command',
      'command',
      'subcommand',
      'operator',
      'command',
      'subcommand',
    ]);
  });

  it('does not treat inherited object keys as subcommands', () => {
    expect(kinds('git constructor', -1, shapes)[1]).toEqual(['constructor', 'argument']);
  });
});

describe('AI prompts', () => {
  const ai: LexOptions = { aiPrompt: true };

  it('marks `# question` as a question for the AI, not a comment', () => {
    expect(kinds('# list big files here', -1, ai)).toEqual([
      ['#', 'aiMarker'],
      ['list big files here', 'aiPrompt'],
    ]);
    expect(kinds('  #', -1, ai)).toEqual([['#', 'aiMarker']]);
  });

  it('leaves comments after a command and lines without AI alone', () => {
    expect(kinds('ls # all', -1, ai).at(-1)).toEqual(['# all', 'comment']);
    expect(kinds('# note')).toEqual([['# note', 'comment']]);
  });
});

describe('styles', () => {
  it('colours only what gives the command its meaning', () => {
    const coloured = (Object.keys(TOKEN_STYLE) as TokenKind[]).filter(
      (k) => TOKEN_STYLE[k].color !== null,
    );
    expect(coloured.sort()).toEqual(
      [
        'aiMarker',
        'assignment',
        'command',
        'comment',
        'keyword',
        'option',
        'subcommand',
        'variable',
      ].sort(),
    );
    // Unknown commands keep their colour and get an error underline instead.
    expect(TOKEN_STYLE.unknownCommand).toEqual({ color: null, error: true });
    expect(TOKEN_STYLE.aiPrompt.color).toBeNull();
  });
});
