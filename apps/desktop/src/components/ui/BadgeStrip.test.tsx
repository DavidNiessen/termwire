// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { fitBadges } from './BadgeStrip';

describe('fitBadges', () => {
  it('shows every badge when they all fit, with no room kept for "+N"', () => {
    // 30 + 4 + 40 + 4 + 20 = 98
    expect(fitBadges([30, 40, 20], 4, 16, 98)).toBe(3);
  });

  it('keeps room for "+N" when some badges are left out', () => {
    // 30 + 4 + 40 = 74, then 4 + 16 for "+1" = 94: two fit in 97, not the third (98).
    expect(fitBadges([30, 40, 20], 4, 16, 97)).toBe(2);
    expect(fitBadges([30, 40, 20], 4, 16, 94)).toBe(2);
    expect(fitBadges([30, 40, 20], 4, 16, 93)).toBe(1);
  });

  it('shows none when not even the first badge fits beside "+N"', () => {
    expect(fitBadges([30, 40], 4, 16, 49)).toBe(0);
    expect(fitBadges([30, 40], 4, 16, 0)).toBe(0);
  });

  it('a single badge needs no room for "+N"', () => {
    expect(fitBadges([30], 4, 16, 30)).toBe(1);
    expect(fitBadges([30], 4, 16, 29)).toBe(0);
  });

  it('has nothing to fit without badges', () => {
    expect(fitBadges([], 4, 16, 100)).toBe(0);
  });
});
