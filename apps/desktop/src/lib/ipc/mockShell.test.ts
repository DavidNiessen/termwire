// SPDX-License-Identifier: GPL-3.0-or-later
import { Terminal } from '@xterm/xterm';
import { afterEach, describe, expect, it } from 'vitest';

import { KEY_SETS } from '@/features/terminal/integrationKeys';
import { parseFrame, rawBytes } from '@/features/terminal/outputFlow';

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

const ROUTER = { type: 'ssh', host: 'router', username: 'deploy' };

/** A mock bash on a host (or `target`), its output in a terminal `cols` wide. */
function open(cols: number, target: Record<string, unknown> = ROUTER) {
  const t = new Terminal({ cols, rows: 12, allowProposedApi: true });
  term = t;
  const parsed: Promise<void>[] = [];
  const channel = {
    onmessage: (m: unknown) => {
      const raw = rawBytes(m);
      const frame = raw && parseFrame(raw);
      if (frame?.kind !== 'terminal') return;
      parsed.push(new Promise((res) => t.write(frame.data, res)));
    },
  };
  id = mockSessionOpen({
    events: channel,
    request: { cols, rows: 12, target },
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

/** A Docker container on this device, as the containers picker opens it. */
const container = (action: { type: 'shell'; shell: null } | { type: 'logs' }) => ({
  type: 'container',
  place: { type: 'local' },
  container: {
    runtime: 'docker',
    target: 'shop-api-1',
    label: 'shop-api-1',
    sudo: false,
    context: null,
    namespace: null,
    container: null,
    workload: null,
    user: null,
  },
  action,
});

describe('mock container sessions', () => {
  it('run a root shell at / that sees the container files', async () => {
    const s = open(60, container({ type: 'shell', shell: null }));
    await wait(400);
    await s.settle();
    expect(s.rows().at(-1)).toBe('root@shop-api-1:/#');
    s.type('ls /app\r');
    await s.settle();
    expect(s.rows().join('\n')).toContain('main.py');
  });

  it('follow the logs, whatever is typed', async () => {
    const s = open(80, container({ type: 'logs' }));
    await wait(400);
    await s.settle();
    expect(s.rows().join('\n')).toContain('Starting shop-api-1');
    s.type('echo typed\r');
    await s.settle();
    expect(s.rows().join('\n')).not.toContain('typed');
  });
});
