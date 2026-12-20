// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { compareNatural } from './collate';

describe('compareNatural', () => {
  it('orders like localeCompare with numeric, base sensitivity', () => {
    const names = ['file10', 'File2', 'file1', 'éclair', 'eclair', 'b', 'A'];
    const expected = [...names].sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }),
    );
    expect([...names].sort(compareNatural)).toEqual(expected);
    expect(compareNatural('file2', 'file10')).toBeLessThan(0);
    expect(compareNatural('Readme', 'README')).toBe(0);
  });
});
