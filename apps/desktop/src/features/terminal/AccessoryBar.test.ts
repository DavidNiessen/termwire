// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { showsAccessoryBar } from './AccessoryBar';

const desktopApp = { mobile: false, tauri: true, coarsePointer: false };
const phoneApp = { mobile: true, tauri: true, coarsePointer: true };

describe('the accessory bar', () => {
  it('shows on phones', () => {
    expect(showsAccessoryBar('phone', phoneApp)).toBe(true);
    expect(showsAccessoryBar('desktop', phoneApp)).toBe(false);
  });

  it('never shows in a narrow desktop window', () => {
    // The quick terminal made small, or a small main window: there is a keyboard.
    for (const bp of ['phone', 'tablet', 'desktop'] as const) {
      expect(showsAccessoryBar(bp, desktopApp)).toBe(false);
      // A touch screen on a desktop has a keyboard too.
      expect(showsAccessoryBar(bp, { ...desktopApp, coarsePointer: true })).toBe(false);
    }
  });

  it('shows in a browser on a touch screen at phone and tablet size', () => {
    const browser = { mobile: false, tauri: false, coarsePointer: true };
    expect(showsAccessoryBar('phone', browser)).toBe(true);
    expect(showsAccessoryBar('tablet', browser)).toBe(true);
    expect(showsAccessoryBar('desktop', browser)).toBe(false);
    expect(showsAccessoryBar('phone', { ...browser, coarsePointer: false })).toBe(false);
  });
});
