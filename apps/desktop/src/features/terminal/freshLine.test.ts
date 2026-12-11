// SPDX-License-Identifier: GPL-3.0-or-later
import { Terminal } from '@xterm/xterm';
import { afterEach, describe, expect, it } from 'vitest';

import { attachFreshLine } from './freshLine';

let term: Terminal | null = null;

const write = (t: Terminal, data: string) =>
  new Promise<void>((resolve) => {
    t.write(data, resolve);
  });

/** A terminal, and where the prompt marks were seen (row, column) by a handler installed first. */
function setup(opts: { enabled?: boolean; ownPrompt?: boolean } = {}) {
  const t = new Terminal({ cols: 40, rows: 10, allowProposedApi: true });
  term = t;
  const marks: [number, number][] = [];
  // Like the other handlers of the marks (blocks, chips), installed before it.
  t.parser.registerOscHandler(133, (data) => {
    if (data.startsWith('A')) {
      const buf = t.buffer.active;
      marks.push([buf.baseY + buf.cursorY, buf.cursorX]);
    }
    return false;
  });
  attachFreshLine(t, {
    enabled: () => opts.enabled ?? true,
    ownPrompt: () => opts.ownPrompt ?? false,
  });
  return { t, marks };
}

const row = (t: Terminal, y: number) =>
  (t.buffer.active.getLine(y)?.translateToString(true) ?? '').trimEnd();

afterEach(() => {
  term?.dispose();
  term = null;
});

describe('fresh line at the prompt mark', () => {
  it('starts the prompt on the next line after output that did not end its line', async () => {
    const { t, marks } = setup();
    await write(t, 'Terminate batch job (Y/N)? \x1b]133;A\x07$ ');
    expect(marks).toEqual([[1, 0]]);
    expect(row(t, 0)).toBe('Terminate batch job (Y/N)?');
    expect(row(t, 1)).toBe('$');
  });

  it('leaves a prompt that starts a line where it is', async () => {
    const { t, marks } = setup();
    await write(t, 'done\r\n\x1b]133;A\x07$ ');
    expect(marks).toEqual([[1, 0]]);
    expect(row(t, 1)).toBe('$');
  });

  it("takes VS Code's mark and marks with options as well", async () => {
    const { t } = setup();
    await write(t, 'foo\x1b]633;A\x07bar\x1b]133;A;cl=m\x07baz');
    expect([row(t, 0), row(t, 1), row(t, 2)]).toEqual(['foo', 'bar', 'baz']);
  });

  it("gives Termwire's prompt a line of its own after a progress line left at its start", async () => {
    const own = setup({ ownPrompt: true });
    await write(own.t, 'Downloading 100%\r\x1b]133;A\x07\r\n\r\n');
    expect(own.marks).toEqual([[1, 0]]);
    expect(row(own.t, 0)).toBe('Downloading 100%');
    own.t.dispose();
    // A shell's own prompt may be drawn again over itself from the start of its row.
    const shell = setup();
    await write(shell.t, '$ ls\r\x1b]133;A\x07');
    expect(shell.marks).toEqual([[0, 0]]);
  });

  it('moves nothing where another program paints the screen, or on the alternate screen', async () => {
    const painted = setup({ enabled: false });
    await write(painted.t, 'foo\x1b]133;A\x07');
    expect(painted.marks).toEqual([[0, 3]]);
    painted.t.dispose();
    const alt = setup();
    await write(alt.t, '\x1b[?1049hfoo\x1b]133;A\x07');
    expect(alt.marks).toEqual([[0, 3]]);
  });

  it('scrolls at the bottom of the screen', async () => {
    const { t, marks } = setup();
    await write(t, `${'line\r\n'.repeat(9)}tail\x1b]133;A\x07$ `);
    expect(marks).toEqual([[10, 0]]);
    expect(row(t, 9)).toBe('tail');
    expect(row(t, 10)).toBe('$');
  });
});
