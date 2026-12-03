// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { minimalEdit, positionAt } from './agentEdits';

function apply(text: string, edit: ReturnType<typeof minimalEdit>): string {
  return edit ? text.slice(0, edit.start) + edit.text + text.slice(edit.end) : text;
}

describe('minimalEdit', () => {
  it('replaces only what changed', () => {
    const before = 'fn a() {}\nfn b() {}\nfn c() {}\n';
    const after = 'fn a() {}\nfn beta() {}\nfn c() {}\n';
    const edit = minimalEdit(before, after);
    expect(edit).toEqual({ start: 14, end: 14, text: 'eta' });
    expect(apply(before, edit)).toBe(after);
  });

  it('handles insertions, deletions and identical text', () => {
    expect(minimalEdit('same', 'same')).toBeNull();
    for (const [a, b] of [
      ['', 'new'],
      ['old', ''],
      ['abc', 'abXbc'],
      ['aaaa', 'aa'],
      ['line\n', 'line\nmore\n'],
    ] as const) {
      expect(apply(a, minimalEdit(a, b))).toBe(b);
    }
  });

  it('never splits a surrogate pair', () => {
    const a = 'x😀y';
    const b = 'x😃y';
    const edit = minimalEdit(a, b);
    expect(edit?.text).toBe('😃');
    expect(apply(a, edit)).toBe(b);
  });
});

describe('positionAt', () => {
  it('counts lines and columns from 1', () => {
    const text = 'ab\ncd\n\nef';
    expect(positionAt(text, 0)).toEqual({ line: 1, column: 1 });
    expect(positionAt(text, 2)).toEqual({ line: 1, column: 3 });
    expect(positionAt(text, 3)).toEqual({ line: 2, column: 1 });
    expect(positionAt(text, 6)).toEqual({ line: 3, column: 1 });
    expect(positionAt(text, text.length)).toEqual({ line: 4, column: 3 });
  });
});
