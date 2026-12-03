// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { fontAvailable, fontLabel, type FontOption } from './fonts';
import { BUNDLED_FONTS } from './model';

describe('fonts', () => {
  it('can always draw bundled and imported fonts', () => {
    expect(fontAvailable(BUNDLED_FONTS.mono)).toBe(true);
    expect(fontAvailable('manrope')).toBe(true);
    expect(fontAvailable('asset:abc123')).toBe(true);
  });

  it('labels fonts by their option, else by their name', () => {
    const options: FontOption[] = [
      { ref: 'asset:abc', label: 'My Font', source: 'imported', monospace: false },
    ];
    expect(fontLabel('asset:abc', options)).toBe('My Font');
    expect(fontLabel('Fira Code', options)).toBe('Fira Code');
  });
});
