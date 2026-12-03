// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { focusIsElsewhere } from './focusReturn';

describe('focus after an overlay closes', () => {
  it('leaves fields, editors and open dialogs alone, takes the rest back to the pane', () => {
    document.body.innerHTML = `
      <button id="trigger">Palette</button>
      <input id="field" />
      <div role="dialog"><button id="inDialog">OK</button></div>
      <div class="xterm"><textarea id="term"></textarea></div>
      <div class="monaco-editor"><div id="code" tabindex="0"></div></div>`;
    const el = (id: string) => document.getElementById(id);
    expect(focusIsElsewhere(document.body)).toBe(false);
    expect(focusIsElsewhere(el('trigger'))).toBe(false);
    expect(focusIsElsewhere(el('term'))).toBe(false);
    expect(focusIsElsewhere(el('field'))).toBe(true);
    expect(focusIsElsewhere(el('inDialog'))).toBe(true);
    expect(focusIsElsewhere(el('code'))).toBe(true);
  });
});
