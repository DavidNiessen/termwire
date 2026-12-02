// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { globToRegExp, parseEditorConfig, resolveEditorConfig } from './editorconfig';

const ROOT = `# top-most
root = true

[*]
indent_style = space
indent_size = 2
end_of_line = lf
insert_final_newline = true
trim_trailing_whitespace = true

[*.{go,mk}]
indent_style = tab
tab_width = 4

[Makefile]
indent_style = tab

[lib/**.py]
indent_size = 4 ; inline comment

[*.md]
trim_trailing_whitespace = false
`;

describe('EditorConfig', () => {
  it('reads sections and the root flag', () => {
    const c = parseEditorConfig(ROOT);
    expect(c.root).toBe(true);
    expect(c.sections.map((s) => s.glob)).toEqual([
      '*',
      '*.{go,mk}',
      'Makefile',
      'lib/**.py',
      '*.md',
    ]);
    expect(c.sections[3]?.props.indent_size).toBe('4');
  });

  it('matches globs as the spec describes', () => {
    expect(globToRegExp('*.js').test('a/b/c.js')).toBe(true);
    expect(globToRegExp('*.js').test('c.jsx')).toBe(false);
    expect(globToRegExp('/top.txt').test('top.txt')).toBe(true);
    expect(globToRegExp('/top.txt').test('sub/top.txt')).toBe(false);
    expect(globToRegExp('lib/**.py').test('lib/a/b.py')).toBe(true);
    expect(globToRegExp('{a,b}.txt').test('b.txt')).toBe(true);
    expect(globToRegExp('file{1..3}.txt').test('x/file2.txt')).toBe(true);
    expect(globToRegExp('file{1..3}.txt').test('file4.txt')).toBe(false);
    expect(globToRegExp('[!a]*.c').test('b.c')).toBe(true);
    expect(globToRegExp('[!a]*.c').test('a.c')).toBe(false);
  });

  it('merges matching sections, nearer files winning', () => {
    const root = { dir: '/p', config: parseEditorConfig(ROOT) };
    expect(resolveEditorConfig('/p/src/app.ts', [root])).toEqual({
      indentStyle: 'space',
      indentSize: 2,
      endOfLine: 'lf',
      insertFinalNewline: true,
      trimTrailingWhitespace: true,
    });
    expect(resolveEditorConfig('/p/main.go', [root])).toMatchObject({
      indentStyle: 'tab',
      tabWidth: 4,
    });
    expect(resolveEditorConfig('/p/lib/x/y.py', [root]).indentSize).toBe(4);
    expect(resolveEditorConfig('/p/README.md', [root]).trimTrailingWhitespace).toBe(false);
    const nested = { dir: '/p/web', config: parseEditorConfig('[*]\nindent_size = 4\n') };
    expect(resolveEditorConfig('/p/web/a.css', [root, nested]).indentSize).toBe(4);
    expect(resolveEditorConfig('/elsewhere/a.css', [])).toEqual({});
  });
});
