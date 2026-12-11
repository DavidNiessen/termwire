// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it } from 'vitest';

import type { FoundPort } from './detect';
import { MAX_PORTS, terminalPorts, usePorts } from './store';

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
});
