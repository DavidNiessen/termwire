// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { PortForward, PortForwardRule } from '@/lib/ipc';

import { portRows } from './rows';

const target = (port: number) => ({ port, host: 'localhost', scheme: 'http' as const, path: '/' });
const forward = (remotePort: number, localPort: number): PortForward => ({
  id: `f${String(remotePort)}`,
  sessionId: 's1',
  remoteHost: 'localhost',
  remotePort,
  localPort,
  connections: 0,
});
const rule = (id: string, destPort: number, host = 'h1'): PortForwardRule => ({
  id,
  label: `rule ${id}`,
  kind: 'local',
  host,
  bindAddress: '127.0.0.1',
  bindPort: 9000 + destPort,
  destHost: 'localhost',
  destPort,
  autoStart: false,
  createdAt: 1,
  updatedAt: 1,
});

describe('portRows', () => {
  it('lists found ports newest first, then the other listening ones by number', () => {
    const { terminal, machine } = portRows({
      found: [target(5173), target(3000)],
      listening: [
        { port: 5432, host: '127.0.0.1' },
        { port: 22, host: 'localhost' },
        { port: 5173, host: 'localhost' },
      ],
      forwards: [forward(5173, 5174)],
      hostId: 'h1',
      rules: [],
      active: [],
    });
    expect(terminal.map((r) => [r.target.port, r.listening, r.forward?.localPort])).toEqual([
      [3000, false, undefined],
      [5173, true, 5174],
    ]);
    expect(machine.map((r) => [r.target.port, r.target.host])).toEqual([
      [22, 'localhost'],
      [5432, '127.0.0.1'],
    ]);
  });

  it('keeps forwards whose port is listed nowhere, and knows nothing when not reading', () => {
    const { terminal, machine } = portRows({
      found: [],
      listening: null,
      forwards: [forward(8080, 49152)],
      hostId: null,
      rules: [],
      active: [],
    });
    expect(terminal.map((r) => [r.target.port, r.listening, r.fromOutput])).toEqual([
      [8080, null, false],
    ]);
    expect(machine).toEqual([]);
  });

  it("finds the host's saved rule of a port, a running one first", () => {
    const rules = [rule('a', 5173), rule('b', 5173), rule('c', 5173, 'other'), rule('d', 3000)];
    const { terminal } = portRows({
      found: [target(3000), target(5173)],
      listening: null,
      forwards: [],
      hostId: 'h1',
      rules,
      active: [{ ruleId: 'b', connections: 1, localAddr: '127.0.0.1:15173' }],
    });
    expect(terminal.map((r) => [r.target.port, r.rule?.rule.id, r.rule?.localPort])).toEqual([
      [5173, 'b', 15173],
      [3000, 'd', null],
    ]);
  });
});
