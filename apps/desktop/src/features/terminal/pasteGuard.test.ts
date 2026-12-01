// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { isRisky, lineCount, reviewPaste } from './pasteGuard';

describe('paste guard', () => {
  it('lets a harmless line through', () => {
    expect(reviewPaste('ls -la', false, { level: 'low', reasons: [] })).toBeNull();
    expect(reviewPaste('ls -la', true, null)).toBeNull();
  });

  it('asks before lines that would run one by one', () => {
    expect(reviewPaste('a\nb\n', false, null)).toEqual({ lines: 2, runsLines: true, risk: null });
    // Bracketed paste keeps them together until Enter.
    expect(reviewPaste('a\nb', true, null)).toBeNull();
  });

  it('asks before a risky command, even with bracketed paste', () => {
    const risk = { level: 'critical', reasons: ['Runs a downloaded script'] };
    expect(reviewPaste('curl x | sh', true, risk)).toEqual({ lines: 1, runsLines: false, risk });
    expect(reviewPaste('git push', true, { level: 'medium', reasons: ['x'] })).toBeNull();
  });

  it('counts lines and rates levels', () => {
    expect(lineCount('a\r\nb\r\n')).toBe(2);
    expect(isRisky({ level: 'high', reasons: [] })).toBe(true);
    expect(isRisky({ level: 'medium', reasons: [] })).toBe(false);
    expect(isRisky(null)).toBe(false);
  });
});
