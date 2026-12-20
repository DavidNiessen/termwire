// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { expandReplacement, replacementEdits } from './replaceText';

/** `lines` with `edits` applied (as Monaco would). */
function apply(lines: string[], edits: ReturnType<typeof replacementEdits>): string {
  const text = lines.join('\n');
  const offset = (line: number, column: number) =>
    lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0) + column - 1;
  let out = text;
  for (const e of [...edits].reverse()) {
    const from = offset(e.range.startLineNumber, e.range.startColumn);
    const to = offset(e.range.endLineNumber, e.range.endColumn);
    out = `${out.slice(0, from)}${e.text}${out.slice(to)}`;
  }
  return out;
}

describe('replacing matches', () => {
  it('expands replacement patterns as String.replace does', () => {
    const cases: [string, RegExp, string][] = [
      ['a-b', /(\w)-(\w)/, '$2-$1'],
      ['a-b', /(?<x>\w)-(?<y>\w)/, '$<y>$<x>$<z>'],
      ['xa-by', /a-b/, "[$`|$&|$'|$$]"],
      ['ab', /(a)/, '$10$0$<n>$2$'],
      ['abcdefghijk', /(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)(k)/, '$11$10$01$99'],
    ];
    for (const [input, re, replacement] of cases) {
      const m = re.exec(input);
      if (!m) throw new Error('no match');
      const ours = `${input.slice(0, m.index)}${expandReplacement(replacement, m, input)}${input.slice(m.index + m[0].length)}`;
      expect(ours).toBe(input.replace(re, replacement));
    }
  });

  it('matches in the whole text, so lookaround sees around the match', () => {
    const lines = ['price: $5 and 5', 'cost: $7'];
    const edits = replacementEdits(lines, /(?<=\$)(\d)/g, '[$1]', true);
    expect(apply(lines, edits)).toBe('price: $[5] and 5\ncost: $[7]');
    const ahead = replacementEdits(['foobar foo'], /foo(?=bar)/g, 'X', true);
    expect(apply(['foobar foo'], ahead)).toBe('Xbar foo');
  });

  it('anchors at the lines, and keeps a plain replacement as it is', () => {
    const lines = ['a1', 'a2'];
    expect(apply(lines, replacementEdits(lines, /^a/gi, '$&$&', true))).toBe('aa1\naa2');
    expect(apply(lines, replacementEdits(lines, /a/g, '$&', false))).toBe('$&1\n$&2');
    expect(replacementEdits(lines, /z/g, 'y', false)).toEqual([]);
  });
});
