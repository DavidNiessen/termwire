// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { Tab } from '@/stores/app';

import { explorerTreeId, treeLives } from './context';

const term = (sessionId: string | null) =>
  ({ id: 't', kind: 'terminal', sessionId }) as unknown as Tab;

describe('treeLives', () => {
  it('keeps trees of open sessions and of other places', () => {
    const tabs = [term('s1'), term(null)];
    expect(treeLives(explorerTreeId({ type: 'session', sessionId: 's1' }, '/x'), tabs)).toBe(true);
    expect(treeLives(explorerTreeId({ type: 'session', sessionId: 's2' }, '/x'), tabs)).toBe(false);
    expect(treeLives(explorerTreeId({ type: 'local' }, '/x'), [])).toBe(true);
    expect(treeLives(explorerTreeId({ type: 'remote', hostId: 'h' }, '/x'), [])).toBe(true);
  });
});
