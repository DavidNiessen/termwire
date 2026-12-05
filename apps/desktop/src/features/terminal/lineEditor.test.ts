// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { acceptKeys } from './autocomplete/controller';
import { deleteSelectionKeys, NEWLINE_KEY } from './keys';
import { LineEditor, selectKey } from './lineEditor';

const typed = (keys: string, history?: string[]) => {
  const e = new LineEditor(history ? { history: () => history } : {});
  const actions = e.feed(keys);
  return { e, actions, line: `${e.text.slice(0, e.cursor)}|${e.text.slice(e.cursor)}` };
};

describe('LineEditor', () => {
  it('types, moves and deletes as readline does', () => {
    expect(typed('echo hi').line).toBe('echo hi|');
    expect(typed('echo hi\x1b[D\x1b[D\x7f').line).toBe('echo|hi');
    expect(typed('echo hi\x01').line).toBe('|echo hi');
    expect(typed('echo hi\x01\x05').line).toBe('echo hi|');
    expect(typed('echo hi\x1b[H\x1b[3~').line).toBe('|cho hi');
    expect(typed('echo hi there\x17').line).toBe('echo hi |');
    expect(typed('echo hi there\x15').line).toBe('|');
    expect(typed('echo hi there\x01\x0b').line).toBe('|');
    expect(typed('echo hi there\x01\x0b\x19').line).toBe('echo hi there|');
    expect(typed('echo hi\x1bb').line).toBe('echo |hi');
    expect(typed('echo hi\x01\x1bf').line).toBe('echo| hi');
    expect(typed('echo hi\x1b\x7f').line).toBe('echo |');
    expect(typed('echo hi\x1b[1;5D').line).toBe('echo |hi');
    expect(typed('ab\x14').line).toBe('ba|');
  });

  it('steps over a character as it shows, not UTF-16 units', () => {
    expect(typed('a👍🏽b\x1b[D\x1b[D').line).toBe('a|👍🏽b');
    expect(typed('a👍🏽\x7f').line).toBe('a|');
  });

  it('runs the line on Enter, and asks for the end of input on Ctrl+D only when empty', () => {
    expect(typed('ls -l\r').actions).toEqual([{ type: 'submit', text: 'ls -l', rest: '' }]);
    expect(typed('\x04').actions).toEqual([{ type: 'eof', rest: '' }]);
    // What follows Enter is not read: it is for the shell.
    const { e, actions } = typed('ls\rpwd\r');
    expect(actions).toEqual([{ type: 'submit', text: 'ls', rest: 'pwd\r' }]);
    expect(e.text).toBe('ls');
    expect(typed('ab\x01\x04').line).toBe('|b');
    expect(typed('\x0c').actions).toEqual([{ type: 'clear' }]);
    expect(typed('\x7f').actions).toEqual([{ type: 'bell' }]);
  });

  it('takes a pasted text as it is, line breaks too, also in pieces', () => {
    const e = new LineEditor();
    e.feed('\x1b[200~for f in *; do\r\n  echo');
    expect(e.text).toBe('');
    e.feed(' $f\ndone\x1b[201~');
    expect(e.text).toBe('for f in *; do\n  echo $f\ndone');
    expect(e.feed('\r')).toEqual([{ type: 'submit', text: e.text, rest: '' }]);
  });

  it('puts a line break in on Shift+Enter, and moves between the lines', () => {
    const { e, line } = typed(`echo a${NEWLINE_KEY}echo bc`);
    expect(line).toBe('echo a\necho bc|');
    e.feed('\x1b[A');
    expect(e.cursor).toBe(6);
    e.feed('\x1b[B');
    expect(e.cursor).toBe(e.text.length);
  });

  it('goes up to a first line that is empty', () => {
    const { e } = typed(NEWLINE_KEY, ['ls']);
    e.feed('\x1b[A');
    expect(e.cursor).toBe(0);
    e.feed('\x1b[B');
    expect(e.text).toBe('\n');
    expect(e.cursor).toBe(1);
  });

  it('steps through the history and back to what was typed', () => {
    const { e } = typed('git', ['ls', 'pwd']);
    e.feed('\x1b[A');
    expect(e.text).toBe('pwd');
    e.feed('\x1b[A\x1b[A');
    expect(e.text).toBe('ls');
    e.feed('\x1b[B');
    expect(e.text).toBe('pwd');
    e.feed('\x1b[B');
    expect(e.text).toBe('git');
  });

  it('undoes a change with Ctrl+_', () => {
    const { e } = typed('echo hi');
    e.feed('\x17');
    expect(e.text).toBe('echo ');
    e.feed('\x1f');
    expect(e.text).toBe('echo hi');
  });

  it('understands the keys the app sends to edit a line', () => {
    // A completion replaces the word before the cursor.
    const { e } = typed('git chec');
    e.feed(
      acceptKeys({
        text: 'checkout',
        label: 'checkout',
        kind: 'subcommand',
        deleteBefore: 4,
        deleteAfter: 0,
      } as Parameters<typeof acceptKeys>[0]),
    );
    expect(e.text).toBe('git checkout ');
    // A selection is deleted with arrows and Backspace.
    e.feed(deleteSelectionKeys({ line: e.text, cursor: e.cursor }, { start: 0, end: 4 }));
    expect(e.text).toBe('checkout ');
  });

  it('leaves out control characters from a paste', () => {
    expect(typed('\x1b[200~a\x1b[31mb\x07c\x1b[201~').e.text).toBe('a[31mbc');
  });

  it('never lets an escape sequence into the line, from wherever its text comes', () => {
    // C1 controls are escape sequences to the terminal too (CSI, OSC, ST).
    expect(typed('\x1b[200~a\x9b31mb\x9d52;c;eA==\x9c\x1b[201~').e.text).toBe('a31mb52;c;eA==');
    expect(typed('a\x9bb').e.text).toBe('ab');
    const e = new LineEditor({ history: () => ['echo \x1b]52;c;eA==\x07hi'] });
    e.feed('\x1b[A');
    expect(e.text).toBe('echo ]52;c;eA==hi');
    e.set('x\x1b[201~\ry');
    expect(e.text).toBe('x[201~y');
  });
});

describe('LineEditor selection', () => {
  it('selects between two offsets with the mouse, or only moves the cursor', () => {
    const r = typed('echo hello');
    r.e.selectRange(5, 99);
    expect(r.e.selection()).toEqual({ anchor: 5, focus: 10 });
    r.e.feed('X');
    expect(r.e.text).toBe('echo X');
    r.e.selectRange(2, 2);
    expect(r.e.selection()).toBeNull();
    expect(r.e.cursor).toBe(2);
  });

  it('selects with the keys the app sends, and typing or Backspace replaces what is selected', () => {
    let r = typed(`echo hello${selectKey('char', -1)}${selectKey('char', -1)}`);
    expect(r.e.selection()).toEqual({ anchor: 10, focus: 8 });
    r.e.feed('p!');
    expect(r.e.text).toBe('echo help!');
    expect(r.e.selection()).toBeNull();

    r = typed(`echo hello world${selectKey('word', -1)}\x7f`);
    expect(r.e.text).toBe('echo hello ');
    r = typed(`echo hi\x01${selectKey('word', 1)}\x1b[3~`);
    expect(r.e.text).toBe('hi');
    r = typed(`echo hi${selectKey('line', -1)}ls`);
    expect(r.e.text).toBe('ls');
    r = typed(`a${NEWLINE_KEY}b${selectKey('all')}`);
    expect(r.e.selection()).toEqual({ anchor: 0, focus: 3 });
  });

  it('replaces the selection with a paste or a new line, and drops it on other keys', () => {
    let r = typed(`echo hi${selectKey('char', -1)}${selectKey('char', -1)}\x1b[200~yo\x1b[201~`);
    expect(r.e.text).toBe('echo yo');
    r = typed(`echo hi${selectKey('line', -1)}${NEWLINE_KEY}`);
    expect(r.e.text).toBe('\n');
    r = typed(`echo hi${selectKey('char', -1)}\x1b[D`);
    expect(r.e.selection()).toBeNull();
    r.e.feed('x');
    expect(r.e.text).toBe('echo xhi');
    r = typed(`echo hi${selectKey('char', -1)}`);
    r.e.deselect();
    r.e.feed('\x7f');
    expect(r.e.text).toBe('echo i');
  });
});
