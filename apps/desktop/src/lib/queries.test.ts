// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { changedQueries } from './queries';

describe('changedQueries', () => {
  it('refreshes only the settings document that changed', () => {
    expect(changedQueries({ kind: 'settings', name: 'tabs' })).toEqual({
      queryKey: ['settings', 'tabs'],
    });
    // Without a name, any document may have changed.
    expect(changedQueries({ kind: 'settings' })).toEqual({ queryKey: ['settings'] });
  });

  it('refreshes the lists of a kind, and everything for a kind it does not know', () => {
    expect(changedQueries({ kind: 'host' })).toEqual({ queryKey: ['hosts'] });
    expect(changedQueries({ kind: 'somethingNew' })).toBeUndefined();
  });
});
