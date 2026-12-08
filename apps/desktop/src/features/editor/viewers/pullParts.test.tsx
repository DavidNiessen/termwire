// SPDX-License-Identifier: GPL-3.0-or-later
import { isValidElement } from 'react';
import { describe, expect, it } from 'vitest';

import { breakAfterSeparators } from './pullParts';

/** The parts as text, with `|` where a line may break. */
const shown = (text: string) =>
  breakAfterSeparators(text)
    .map((p) => (typeof p === 'string' ? p : isValidElement(p) ? '|' : '?'))
    .join('');

describe('breakAfterSeparators', () => {
  it('lets a branch name wrap after its slashes and its owner', () => {
    expect(shown('feature/dark-mode')).toBe('feature/|dark-mode');
    expect(shown('dependabot:dependabot/npm/vite-6.0.2')).toBe(
      'dependabot:|dependabot/|npm/|vite-6.0.2',
    );
  });

  it('leaves a name without separators as it is', () => {
    expect(shown('main')).toBe('main');
    expect(shown('a/')).toBe('a/|');
  });
});
