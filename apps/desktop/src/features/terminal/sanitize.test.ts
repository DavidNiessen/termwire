// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import {
  forProgram,
  isMultiLine,
  pasteKeys,
  plainTerminalText,
  sanitizePaste,
  stripControls,
  visibleControls,
} from './sanitize';

describe('terminal text sanitizing', () => {
  it('types no control characters', () => {
    expect(stripControls('ls\r rm -rf ~\x1b[2K\u009b\x7f\tx')).toBe('ls rm -rf ~[2Kx');
  });

  it('keeps pastes from ending bracketed paste or sending keys', () => {
    expect(sanitizePaste('echo a\x1b[201~\rrm -rf ~\x1b[200~')).toBe('echo a\rrm -rf ~');
    expect(sanitizePaste('a\tb\r\nc\x03\x1b]0;x\x07\u009b')).toBe('a\tb\r\nc]0;x');
    expect(isMultiLine('one line')).toBe(false);
    expect(isMultiLine('rm -rf ~\n')).toBe(true);
    expect(isMultiLine('a\rb')).toBe(true);
  });

  it('marks a paste all the way to the program, which gets the marks only if it asked', () => {
    const keys = pasteKeys('echo one \\\n  two\r\nls');
    expect(keys).toBe('\x1b[200~echo one \\\r  two\rls\x1b[201~');
    expect(forProgram(keys, true)).toBe(keys);
    // Without bracketed paste, as a terminal sends a paste: each line break is Enter.
    expect(forProgram(keys, false)).toBe('echo one \\\r  two\rls');
    // Keys around it are kept either way.
    expect(forProgram(`x${keys}\r`, false)).toBe('xecho one \\\r  two\rls\r');
    expect(forProgram('plain keys\r', false)).toBe('plain keys\r');
  });

  it('writes banners as plain text', () => {
    expect(plainTerminalText('Welcome\n\x1b]0;pwned\x07\x1b[2J\tnow\r\nbye\r')).toBe(
      'Welcome\r\n]0;pwned[2J\tnow\r\nbye\r\n',
    );
  });

  it('shows control characters', () => {
    expect(visibleControls('a\x1b[31mb\tc\r\nd\x7f\u009b')).toBe('a^[[31mb\\tc\nd^?\\x9b');
    expect(visibleControls('x'.repeat(10), 4)).toBe('xxxx…');
  });
});
