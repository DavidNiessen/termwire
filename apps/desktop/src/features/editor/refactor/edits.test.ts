// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { applyTextEdits, fileSteps, linePreview, lineStarts } from './edits';

const at = (line: number, character: number) => ({ line, character });
const edit = (l1: number, c1: number, l2: number, c2: number, newText: string) => ({
  range: { start: at(l1, c1), end: at(l2, c2) },
  newText,
});

describe('workspace edits', () => {
  it('keeps the order of document changes, file operations included', () => {
    const steps = fileSteps({
      documentChanges: [
        { textDocument: { uri: 'file:///a/Foo.kt', version: 3 }, edits: [edit(0, 6, 0, 9, 'Bar')] },
        { kind: 'rename', oldUri: 'file:///a/Foo.kt', newUri: 'file:///a/Bar.kt' },
        { textDocument: { uri: 'file:///a/Use.kt' }, edits: [] },
        { kind: 'delete', uri: 'file:///a/Old.kt', options: { ignoreIfNotExists: true } },
      ],
    });
    expect(steps.map((s) => s.kind)).toEqual(['edit', 'rename', 'delete']);
    expect(steps[1]).toEqual({
      kind: 'rename',
      oldUri: 'file:///a/Foo.kt',
      newUri: 'file:///a/Bar.kt',
    });
  });

  it('takes changes by file when there are no document changes', () => {
    const steps = fileSteps({
      changes: { 'file:///a.ts': [edit(0, 0, 0, 1, 'b')], 'file:///b.ts': [] },
    });
    expect(steps).toEqual([{ kind: 'edit', uri: 'file:///a.ts', edits: [edit(0, 0, 0, 1, 'b')] }]);
  });

  it('applies edits to the text as it was before any of them', () => {
    const text = 'val foo = 1\r\nprintln(foo + foo)\n';
    const out = applyTextEdits(text, [
      edit(1, 14, 1, 17, 'bar'),
      edit(0, 4, 0, 7, 'bar'),
      edit(1, 8, 1, 11, 'bar'),
    ]);
    expect(out).toBe('val bar = 1\r\nprintln(bar + bar)\n');
    // Inserts at the same spot keep their order; positions past a line's end stop at it.
    expect(applyTextEdits('ab', [edit(0, 1, 0, 1, 'x'), edit(0, 1, 0, 1, 'y')])).toBe('axyb');
    expect(applyTextEdits('ab\ncd', [edit(0, 99, 0, 99, '!')])).toBe('ab!\ncd');
    expect(() => applyTextEdits('abcd', [edit(0, 0, 0, 3, ''), edit(0, 2, 0, 4, '')])).toThrow();
  });

  it('shows the line of a spot without its indentation', () => {
    const text = 'class A {\n    fun foo() = foo()\n}\n';
    const p = linePreview(text, lineStarts(text), {
      start: at(1, 16),
      end: at(1, 19),
    });
    expect(p).toEqual({ line: 2, column: 17, before: 'fun foo() = ', match: 'foo', after: '()' });
  });
});
