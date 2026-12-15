// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it } from 'vitest';

import type { FoundPort } from './detect';
import { GRACE_MS, MAX_PORTS, needsListening, terminalPorts, usePorts } from './store';

const p = (port: number): FoundPort => ({ port, host: 'localhost', scheme: 'http', path: '/' });
const state = (tab = 't1', session: string | null = 's1') =>
  terminalPorts(usePorts.getState().terminals, tab, session);

describe('ports store', () => {
  beforeEach(() => usePorts.setState({ terminals: {} }));

  it('keeps each port once and offers the newest new one', () => {
    const { found } = usePorts.getState();
    found('t1', 's1', [p(5173)], true);
    found('t1', 's1', [p(5173), p(3000)], true);
    expect(state()?.ports.map((x) => x.port)).toEqual([5173, 3000]);
    expect(state()?.notice).toBe(3000);
    // Without notifications, nothing is offered.
    found('t1', 's1', [p(4000)], false);
    expect(state()?.notice).toBe(3000);
    expect(state('t2')).toBeNull();
  });

  it('does not offer an answered port again', () => {
    const { found, answer } = usePorts.getState();
    found('t1', 's1', [p(5173)], true);
    answer('t1', 5173);
    expect(state()?.notice).toBeNull();
    found('t1', 's1', [p(5173)], true);
    expect(state()?.notice).toBeNull();
    // Answering another port leaves the notice alone.
    found('t1', 's1', [p(3000)], true);
    answer('t1', 9999);
    expect(state()?.notice).toBe(3000);
  });

  it('starts over for a new session and forgets a closed terminal', () => {
    const { found, forget } = usePorts.getState();
    found('t1', 's1', [p(5173)], true);
    found('t1', 's2', [p(3000)], true);
    expect(state('t1', 's1')).toBeNull();
    expect(state('t1', 's2')?.ports.map((x) => x.port)).toEqual([3000]);
    forget('t1');
    expect(usePorts.getState().terminals).toEqual({});
  });

  it('bounds the ports kept per terminal', () => {
    const { found } = usePorts.getState();
    for (let i = 0; i < MAX_PORTS * 3; i++) found('t1', 's1', [p(1000 + i)], true);
    expect(state()?.ports).toHaveLength(MAX_PORTS);
    // A port past the bound is not offered either.
    expect(state()?.notice).toBe(1000 + MAX_PORTS - 1);
  });

  it('leaves the state alone when nothing is new', () => {
    const { found } = usePorts.getState();
    found('t1', 's1', [p(5173)], true);
    const before = usePorts.getState().terminals;
    found('t1', 's1', [p(5173)], true);
    expect(usePorts.getState().terminals).toBe(before);
  });

  const ports = () => state()?.ports.map((x) => x.port);

  it('drops the ports of a command when it ends and nothing can tell they are still there', () => {
    const { found, commandEnded } = usePorts.getState();
    found('t1', 's1', [p(5173)], true, { command: 7, ended: false });
    found('t1', 's1', [p(3000)], true, { command: 8, ended: false });
    expect(state()?.notice).toBe(3000);
    expect(needsListening(state())).toBe(false);
    commandEnded('t1', 's1', 8, false);
    expect(ports()).toEqual([5173]);
    // Its notice went with it.
    expect(state()?.notice).toBeNull();
    // Another command's end, or another session's, changes nothing.
    const before = usePorts.getState().terminals;
    commandEnded('t1', 's1', 99, false);
    commandEnded('t1', 's2', 7, false);
    expect(usePorts.getState().terminals).toBe(before);
  });

  it('keeps an ended command’s port only if the machine still listens on it after the end', () => {
    const { found, commandEnded, listening } = usePorts.getState();
    found('t1', 's1', [p(5173), p(3000)], true, { command: 7, ended: false });
    commandEnded('t1', 's1', 7, true, 1000);
    // Waiting for the machine to say: no notice meanwhile.
    expect(state()?.notice).toBeNull();
    expect(needsListening(state())).toBe(true);
    // A read from before the end tells nothing.
    listening('t1', 's1', { ports: [], at: 999 }, 1100);
    expect(ports()).toEqual([5173, 3000]);
    // A server it started in the background still listens on 5173; 3000 is gone.
    listening('t1', 's1', { ports: [5173, 22], at: 1001 }, 1100);
    expect(ports()).toEqual([5173]);
    expect(state()?.ports[0]).toMatchObject({ command: null, ended: null });
    // When it no longer does, it goes too.
    const later = Date.now() + GRACE_MS * 2;
    listening('t1', 's1', { ports: [22], at: later }, later);
    expect(ports()).toEqual([]);
  });

  it('drops an ended command’s ports when the machine can’t be read', () => {
    const { found, commandEnded, listening } = usePorts.getState();
    found('t1', 's1', [p(5173)], true, { command: 7, ended: false });
    found('t1', 's1', [p(4000)], true);
    commandEnded('t1', 's1', 7, true, 1000);
    listening('t1', 's1', { ports: null, at: 2000 }, 2000);
    // The port found without a command is kept while nothing tells it is gone.
    expect(ports()).toEqual([4000]);
  });

  it('gives a port found without a command a moment to start listening', () => {
    const { found, listening } = usePorts.getState();
    found('t1', 's1', [p(8000)], true);
    const seen = state()?.ports[0]?.seen ?? 0;
    listening('t1', 's1', { ports: [], at: seen }, seen + GRACE_MS - 1);
    expect(ports()).toEqual([8000]);
    expect(state()?.notice).toBe(8000);
    listening('t1', 's1', { ports: [8000], at: seen }, seen + GRACE_MS * 2);
    expect(ports()).toEqual([8000]);
    listening('t1', 's1', { ports: [], at: seen }, seen + GRACE_MS);
    expect(ports()).toEqual([]);
    expect(state()?.notice).toBeNull();
  });

  it('a port said again by a running command becomes its own', () => {
    const { found, commandEnded } = usePorts.getState();
    found('t1', 's1', [p(5173)], true);
    found('t1', 's1', [p(5173)], true, { command: 3, ended: false });
    expect(state()?.ports[0]?.command).toBe(3);
    commandEnded('t1', 's1', 3, false);
    expect(ports()).toEqual([]);
  });

  it('offers nothing a command said after it ended', () => {
    const { found } = usePorts.getState();
    found('t1', 's1', [p(5173)], true, { command: 3, ended: true });
    expect(state()?.notice).toBeNull();
    expect(state()?.ports[0]?.ended).not.toBeNull();
  });
});
