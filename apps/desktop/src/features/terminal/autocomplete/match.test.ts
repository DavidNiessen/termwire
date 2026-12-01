// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { CompletionItem } from '@/lib/ipc';

import { acceptKeys, ghostFor, ghostWord, listItems } from './controller';
import { highlightRuns, matchIndexes, queryFor } from './match';

const item = (p: Partial<CompletionItem>): CompletionItem => ({
  text: '',
  label: '',
  description: null,
  kind: 'history',
  deleteBefore: 0,
  deleteAfter: 0,
  ...p,
});

describe('match highlighting', () => {
  it('prefers a prefix, else a subsequence', () => {
    expect(matchIndexes('checkout', 'che')).toEqual([0, 1, 2]);
    expect(matchIndexes('checkout', 'chkt')).toEqual([0, 1, 4, 7]);
    expect(matchIndexes('checkout', 'x')).toEqual([]);
    expect(highlightRuns('abc', [0, 2])).toEqual([
      { text: 'a', hit: true },
      { text: 'b', hit: false },
      { text: 'c', hit: true },
    ]);
  });

  it('matches paths by their last segment', () => {
    expect(queryFor('src/comp', 'path')).toBe('comp');
    expect(queryFor('"$HO', 'value')).toBe('$HO');
    expect(queryFor('--format=js', 'value')).toBe('js');
  });
});

describe('ghost text', () => {
  it('continues the line with the first suggestion that fits', () => {
    const items = [
      item({ kind: 'command', text: 'gitk', deleteBefore: 3 }),
      item({ text: 'git push origin main', deleteBefore: 6 }),
    ];
    expect(ghostFor({ line: 'git pu', cursor: 6 }, items)).toBe('sh origin main');
    // Any kind: a subcommand first in the list wins over history after it.
    expect(
      ghostFor({ line: 'git pu', cursor: 6 }, [
        item({ kind: 'subcommand', text: 'pull', deleteBefore: 2 }),
        ...items,
      ]),
    ).toBe('ll');
    expect(
      ghostFor({ line: 'cd Doc', cursor: 6 }, [
        item({ kind: 'path', text: 'Documents/', deleteBefore: 3 }),
      ]),
    ).toBe('uments/');
    // Not in the middle of the line, nor for history that does not continue it.
    expect(ghostFor({ line: 'git pu', cursor: 3 }, items)).toBeNull();
    expect(ghostFor({ line: 'git pull', cursor: 8 }, items)).toBeNull();
    // A history match for the command after a pipe replaces only that command.
    expect(
      ghostFor({ line: 'ls | gr', cursor: 7 }, [item({ text: 'grep -i x', deleteBefore: 2 })]),
    ).toBe('ep -i x');
    expect(ghostWord(' origin main')).toBe(' origin');
  });

  it('types the keys that insert a suggestion', () => {
    expect(acceptKeys(item({ kind: 'subcommand', text: 'checkout', deleteBefore: 2 }))).toBe(
      '\x7f\x7fcheckout ',
    );
    expect(acceptKeys(item({ kind: 'path', text: 'src/', deleteBefore: 1 }))).toBe('\x7fsrc/');
  });
});

describe('suggestion list', () => {
  it('keeps a word typed in full, first and with its description', () => {
    const pwd = item({
      text: 'pwd',
      label: 'pwd',
      kind: 'command',
      description: 'Print the current directory (Get-Location)',
      deleteBefore: 3,
    });
    const flyout = item({
      text: 'PasswordOnWakeSettingFlyout',
      label: 'PasswordOnWakeSettingFlyout',
      kind: 'command',
      deleteBefore: 3,
    });
    expect(listItems([flyout, pwd], 'pwd').map((i) => i.text)).toEqual([
      'pwd',
      'PasswordOnWakeSettingFlyout',
    ]);
    // PowerShell and cmd ignore case.
    expect(listItems([flyout, pwd], 'PWD')[0]?.text).toBe('pwd');
    expect(listItems([pwd], 'pwd')).toEqual([pwd]);
  });

  it('does not open just to repeat the word', () => {
    const same = item({ text: 'make', label: 'make', kind: 'history' });
    expect(listItems([same], 'make')).toEqual([]);
    expect(listItems([], 'make')).toEqual([]);
  });

  it('shows at most a page of rows', () => {
    const many = Array.from({ length: 20 }, (_, i) => item({ text: `cmd${String(i)}` }));
    expect(listItems(many, 'cm')).toHaveLength(8);
  });
});
