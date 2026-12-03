// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { EDIT_BELL_MS, EditBellFilter, isLineEditKey } from './bell';

describe('line-editing keys', () => {
  it('knows the keys a line editor beeps at when they have nothing to do', () => {
    for (const key of [
      '\x7f',
      '\b',
      '\x1b\x7f',
      '\t',
      '\x1b[3~',
      '\x1b[3;5~',
      '\x1b[A',
      '\x1b[D',
      '\x1bOC',
      '\x1b[1;5D',
      '\x1b[H',
      '\x1bOF',
      '\x1b[1~',
      '\x1b[4~',
      '\x17',
      '\x15',
    ])
      expect(isLineEditKey(key), JSON.stringify(key)).toBe(true);
  });

  it('leaves typing, Enter and other keys out', () => {
    for (const key of ['a', 'ls', '\r', '\x03', '\x04', '\x1b', '\x1b[200~', 'echo \x07'])
      expect(isLineEditKey(key), JSON.stringify(key)).toBe(false);
  });
});

describe('the bell after a line-editing key', () => {
  it('is the line editor answering Backspace at the prompt', () => {
    const f = new EditBellFilter();
    f.noteKey('\x7f', true, 1000);
    expect(f.fromLineEditor(1000 + 40)).toBe(true);
    expect(f.fromLineEditor(1000 + EDIT_BELL_MS)).toBe(true);
    // Later on, a bell is a notification again.
    expect(f.fromLineEditor(1000 + EDIT_BELL_MS + 1)).toBe(false);
  });

  it('rings while a command runs, without a key and after other keys', () => {
    const f = new EditBellFilter();
    expect(f.fromLineEditor(1000)).toBe(false);
    f.noteKey('\x7f', false, 1000);
    expect(f.fromLineEditor(1010)).toBe(false);
    // Backspace, then Enter running `printf '\a'`: that bell rings.
    f.noteKey('\x7f', true, 2000);
    f.noteKey('\r', true, 2100);
    expect(f.fromLineEditor(2120)).toBe(false);
  });
});
