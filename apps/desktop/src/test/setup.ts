// SPDX-License-Identifier: GPL-3.0-or-later
import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

import { fakeMatchMedia } from './media';

// jsdom has no media queries: none holds (a desktop window, a mouse, no preference asked for).
if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
  window.matchMedia = fakeMatchMedia(() => false);
}

afterEach(() => {
  cleanup();
});
