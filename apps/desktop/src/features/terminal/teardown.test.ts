// SPDX-License-Identifier: GPL-3.0-or-later
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { disposeSoon, flushTeardowns, PENDING_TEARDOWNS } from './teardown';

describe('disposing closed terminals', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'],
    });
  });
  afterEach(() => {
    flushTeardowns();
    vi.useRealTimers();
  });

  /** Lets the next frame paint and the task after it run. */
  function nextFrame() {
    vi.advanceTimersToNextFrame();
    // (A zero delay is at least 1 ms for the fake timers too.)
    vi.advanceTimersByTime(1);
  }

  it('waits until a frame was painted, then disposes one terminal per frame', () => {
    const done: number[] = [];
    disposeSoon(() => done.push(1));
    disposeSoon(() => done.push(2));
    expect(done).toEqual([]);
    nextFrame();
    expect(done).toEqual([1]);
    nextFrame();
    expect(done).toEqual([1, 2]);
  });

  it('disposes the oldest at once when too many wait', () => {
    const done: number[] = [];
    for (let i = 0; i < PENDING_TEARDOWNS + 2; i++) disposeSoon(() => done.push(i));
    expect(done).toEqual([0, 1]);
    flushTeardowns();
    expect(done).toHaveLength(PENDING_TEARDOWNS + 2);
  });

  it('goes on after a disposal that fails', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const done: number[] = [];
    disposeSoon(() => {
      throw new Error('boom');
    });
    disposeSoon(() => done.push(2));
    nextFrame();
    nextFrame();
    expect(done).toEqual([2]);
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });
});
