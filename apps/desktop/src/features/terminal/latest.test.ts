// SPDX-License-Identifier: GPL-3.0-or-later
import { afterEach, describe, expect, it, vi } from 'vitest';

import { latestEvery } from './latest';

describe('latest value', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('passes the first change on at once and the last of a burst later', () => {
    vi.useFakeTimers();
    const seen: string[] = [];
    const title = latestEvery((v: string) => seen.push(v), 250);
    title.set('⠋ working');
    expect(seen).toEqual(['⠋ working']);
    for (const frame of ['⠙', '⠹', '⠸', '⠼']) title.set(`${frame} working`);
    expect(seen).toHaveLength(1);
    vi.advanceTimersByTime(250);
    expect(seen).toEqual(['⠋ working', '⠼ working']);
    // Quiet: the next change goes at once again (after the interval).
    vi.advanceTimersByTime(250);
    title.set('done');
    expect(seen.at(-1)).toBe('done');
  });

  it('skips unchanged values, flushes what waits and cancels', () => {
    vi.useFakeTimers();
    const seen: string[] = [];
    const title = latestEvery((v: string) => seen.push(v), 250);
    title.set('a');
    title.set('b');
    title.flush();
    expect(seen).toEqual(['a', 'b']);
    title.set('b');
    expect(seen).toEqual(['a', 'b']);
    title.set('c');
    title.set('d');
    title.cancel();
    vi.advanceTimersByTime(1000);
    expect(seen).toEqual(['a', 'b', 'c']);
  });
});
