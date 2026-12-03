// SPDX-License-Identifier: GPL-3.0-or-later
import { Terminal } from '@xterm/xterm';
import { afterEach, describe, expect, it } from 'vitest';

import { caretHidden, hideCaretWhen } from './caret';

let term: Terminal | null = null;
afterEach(() => {
  term?.dispose();
  term = null;
});

describe('hideCaretWhen', () => {
  it('hides the caret while asked to, and keeps what the program asks for', async () => {
    const t = new Terminal({ cols: 20, rows: 4, allowProposedApi: true });
    term = t;
    const write = (d: string) => new Promise<void>((resolve) => t.write(d, resolve));
    let hide = false;
    const undo = hideCaretWhen(t, () => hide);
    expect(caretHidden(t)).toBe(false);
    hide = true;
    expect(caretHidden(t)).toBe(true);
    hide = false;
    // The program hides it (`CSI ?25l`) and shows it again.
    await write('\x1b[?25l');
    expect(caretHidden(t)).toBe(true);
    hide = true;
    await write('\x1b[?25h');
    expect(caretHidden(t)).toBe(true);
    hide = false;
    expect(caretHidden(t)).toBe(false);
    // Undone: only the program's say again.
    undo();
    hide = true;
    expect(caretHidden(t)).toBe(false);
    await write('\x1b[?25l');
    expect(caretHidden(t)).toBe(true);
  });
});
