// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import {
  isMultiLine,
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
