// SPDX-License-Identifier: GPL-3.0-or-later
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('useExplorer persistence', () => {
  afterEach(() => {
    localStorage.clear();
    vi.resetModules();
  });

  it('drops the hidden files toggle of version 2 (now a setting)', async () => {
    localStorage.setItem(
      'termwire-explorer',
      JSON.stringify({
        state: { open: true, width: 320, view: 'git', showHidden: false },
        version: 2,
      }),
    );
    const { useExplorer } = await import('./store');
    const s = useExplorer.getState();
    expect(s).toMatchObject({ open: true, width: 320, view: 'git' });
    expect(s).not.toHaveProperty('showHidden');
    expect(JSON.parse(localStorage.getItem('termwire-explorer') ?? '{}')).toEqual({
      state: { open: true, width: 320, view: 'git' },
      version: 3,
    });
  });
});
