// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { blockMarkdown, diffStats, filterLines, lineDiff } from './blockTools';

describe('block tools', () => {
  it('writes a block as Markdown, with a fence longer than any in the output', () => {
    expect(blockMarkdown({ command: 'ls', output: 'a\nb\n', exit: 0 })).toBe(
      '```console\n$ ls\na\nb\n```\n',
    );
    expect(blockMarkdown({ command: 'cat x.md', output: '```js\n1\n```', exit: 1 })).toBe(
      '````console\n$ cat x.md\n```js\n1\n```\n````\n\nExit status 1\n',
    );
  });

  it('filters output lines by text or regular expression', () => {
    const out = 'GET /a 200\nGET /b 500\nPOST /c 500\n';
    expect(filterLines(out, '').length).toBe(3);
    expect(filterLines(out, 'post')).toEqual([{ n: 3, text: 'POST /c 500', match: [0, 4] }]);
    expect(filterLines(out, '/ 5\\d\\d$/').map((l) => l.n)).toEqual([2, 3]);
    expect(filterLines(out, '/(/')).toEqual([]);
  });

  it('diffs two outputs line by line', () => {
    const d = lineDiff('a\nb\nc\nd\n', 'a\nc\nd\ne\n');
    expect(d).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'removed', text: 'b' },
      { kind: 'same', text: 'c' },
      { kind: 'same', text: 'd' },
      { kind: 'added', text: 'e' },
    ]);
    expect(diffStats(d)).toEqual({ added: 1, removed: 1 });
    expect(lineDiff('x', 'x')).toEqual([{ kind: 'same', text: 'x' }]);
  });
});
