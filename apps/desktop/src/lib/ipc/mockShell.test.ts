// SPDX-License-Identifier: GPL-3.0-or-later
import { Terminal } from '@xterm/xterm';
import { afterEach, describe, expect, it } from 'vitest';

import { KEY_SETS } from '@/features/terminal/integrationKeys';

import { mockSessionClose, mockSessionOpen, mockSessionWrite } from './mockShell';

let term: Terminal | null = null;
let id: string | null = null;
afterEach(() => {
  if (id) mockSessionClose({ id });
  id = null;
  term?.dispose();
  term = null;
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A mock bash on a host, its output in a terminal `cols` wide. */
function open(cols: number) {
  const t = new Terminal({ cols, rows: 12, allowProposedApi: true });
  term = t;
  const parsed: Promise<void>[] = [];
  const channel = {
    onmessage: (m: { type: string; data?: string }) => {
      if (m.type !== 'output' || !m.data) return;
      const bytes = Uint8Array.from(atob(m.data), (c) => c.charCodeAt(0));
      parsed.push(new Promise((res) => t.write(bytes, res)));
    },
  };
  id = mockSessionOpen({
    events: channel,
    request: { cols, rows: 12, target: { type: 'ssh', host: 'router', username: 'deploy' } },
  });
  /** Lets the shell answer and the terminal parse it. */
  const settle = async () => {
    await wait(50);
    await Promise.all(parsed);
  };
  const rows = () => {
    const buf = t.buffer.active;
    const out: string[] = [];
    for (let y = 0; y < buf.length; y++)
      out.push((buf.getLine(y)?.translateToString(true) ?? '').trimEnd());
    return out.filter((r) => r !== '');
  };
  const type = (data: string) => mockSessionWrite({ id, data });
  return { settle, rows, type };
}

describe('mock bash', () => {
  it('clears every row of a line wider than the terminal when the line is taken', async () => {
    const s = open(30);
    await s.settle();
    await wait(400);
    await s.settle();
    expect(s.rows().at(-1)).toBe('deploy@router:~$');
    // Wider than the terminal: on two rows after the prompt.
    const long = `echo ${'x'.repeat(30)}`;
    s.type(long);
    await s.settle();
    expect(s.rows().slice(-2)).toEqual([`deploy@router:~$ ${long}`.slice(0, 30), 'x'.repeat(22)]);
    // The key that takes the line: bash (readline) clears the line, every row of it, before
    // the key's command runs; the prompt is drawn again after it.
    s.type(KEY_SETS.csi.take);
    await s.settle();
    expect(s.rows().slice(-2)).not.toContain(`deploy@router:~$ ${long}`.slice(0, 30));
    expect(s.rows().at(-1)).toBe('deploy@router:~$');
  });
});
