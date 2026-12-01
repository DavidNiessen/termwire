// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { focusIsElsewhere } from './focusReturn';

describe('focus after an overlay closes', () => {
  it('leaves fields and open dialogs alone, takes the rest back to the terminal', () => {
    document.body.innerHTML = `
      <button id="trigger">Palette</button>
      <input id="field" />
      <div role="dialog"><button id="inDialog">OK</button></div>
      <div class="xterm"><textarea id="term"></textarea></div>`;
    const el = (id: string) => document.getElementById(id);
    expect(focusIsElsewhere(document.body)).toBe(false);
    expect(focusIsElsewhere(el('trigger'))).toBe(false);
    expect(focusIsElsewhere(el('term'))).toBe(false);
    expect(focusIsElsewhere(el('field'))).toBe(true);
    expect(focusIsElsewhere(el('inDialog'))).toBe(true);
  });
});
