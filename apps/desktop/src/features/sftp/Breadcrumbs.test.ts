// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { breadcrumbs, fitCrumbs } from './Breadcrumbs';

describe('breadcrumbs', () => {
  it('splits POSIX and Windows paths', () => {
    expect(breadcrumbs('/home/you')).toEqual([
      { name: '/', path: '/' },
      { name: 'home', path: '/home' },
      { name: 'you', path: '/home/you' },
    ]);
    expect(breadcrumbs('C:\\Users\\david')).toEqual([
      { name: 'C:', path: 'C:\\' },
      { name: 'Users', path: 'C:\\Users' },
      { name: 'david', path: 'C:\\Users\\david' },
    ]);
  });

  it('folds the folders after the first one until the rest fits', () => {
    // "/" 20, then four folders of 50 (with their separators); "…" 30 with its separator.
    const widths = [20, 50, 50, 50, 50];
    expect(fitCrumbs(widths, 30, 220)).toEqual({ hidden: 0, tailOnly: false });
    expect(fitCrumbs(widths, 30, 219)).toEqual({ hidden: 1, tailOnly: false });
    expect(fitCrumbs(widths, 30, 150)).toEqual({ hidden: 2, tailOnly: false });
    expect(fitCrumbs(widths, 30, 100)).toEqual({ hidden: 3, tailOnly: false });
  });

  it('keeps only "…" and the last folder when nothing else fits', () => {
    expect(fitCrumbs([20, 50, 50], 30, 99)).toEqual({ hidden: 2, tailOnly: true });
    expect(fitCrumbs([20, 50], 30, 60)).toEqual({ hidden: 1, tailOnly: true });
    // A single crumb is never folded: it is cut short.
    expect(fitCrumbs([80], 30, 40)).toEqual({ hidden: 0, tailOnly: false });
  });
});
