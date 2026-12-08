// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { forkPlan } from './fork';

describe('forking', () => {
  it('makes the fork origin and the original upstream, as gh does', () => {
    expect(forkPlan(['origin'], 'origin', 'you', 'swap')).toEqual({
      rename: { from: 'origin', to: 'upstream' },
      add: 'origin',
    });
    // Whatever the original's remote is called.
    expect(forkPlan(['github', 'mirror'], 'github', 'you', 'swap')).toEqual({
      rename: { from: 'github', to: 'upstream' },
      add: 'github',
    });
    // Not when upstream is taken.
    expect(forkPlan(['origin', 'upstream'], 'origin', 'you', 'swap')).toBeNull();
  });

  it('adds the fork beside the others, named after its owner', () => {
    expect(forkPlan(['origin'], 'origin', 'you', 'beside')).toEqual({ rename: null, add: 'you' });
    expect(forkPlan(['origin', 'you', 'you-2'], 'origin', 'you', 'beside')?.add).toBe('you-3');
    expect(forkPlan(['origin'], 'origin', '-odd', 'beside')?.add).toBe('fork');
  });
});
