// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { atEmptyPrompt, idleEscape, setIdleEscapeHandler } from './idleEscape';

describe('Esc at an empty prompt', () => {
  it('is only the shell waiting with nothing typed', () => {
    expect(atEmptyPrompt('input', '', false)).toBe(true);
    // A command being typed, or one running (vim, less, a REPL), keeps Esc.
    expect(atEmptyPrompt('input', 'git st', false)).toBe(false);
    expect(atEmptyPrompt('input', ' ', false)).toBe(false);
    expect(atEmptyPrompt('running', '', false)).toBe(false);
    expect(atEmptyPrompt('input', '', true)).toBe(false);
    // Without shell integration nothing is known: Esc goes to the terminal.
    expect(atEmptyPrompt('unknown', '', false)).toBe(false);
    expect(atEmptyPrompt('input', null, false)).toBe(false);
  });

  it('goes to the handler a window set, until it is taken back', () => {
    expect(idleEscape()).toBe(false);
    let hidden = 0;
    const undo = setIdleEscapeHandler(() => {
      hidden += 1;
      return true;
    });
    expect(idleEscape()).toBe(true);
    expect(hidden).toBe(1);
    undo();
    expect(idleEscape()).toBe(false);
  });
});
