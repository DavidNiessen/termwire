// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { Transfer } from '@/lib/ipc';

import { pathKey, transferAt, transfersByPath } from './transfers';

const tr = (id: string, from: string, to: string, state: Transfer['state']): Transfer => ({
  id,
  name: id,
  sourcePath: from,
  destinationPath: to,
  fromPlace: 'local',
  toPlace: 'host:h',
  state,
  done: null,
  total: null,
  rate: null,
  error: null,
});

describe('transfersByPath', () => {
  const local = { kind: 'local', path: null } as const;
  const host = { kind: 'remote', hostId: 'h', path: null } as const;

  it('finds a transfer by either end, on its place', () => {
    const list = [tr('a', '/home/a.txt', '/srv/a.txt', 'running')];
    expect(transfersByPath(list, local).get(pathKey('/home/a.txt'))?.id).toBe('a');
    expect(transfersByPath(list, host).get(pathKey('/srv/a.txt/'))?.id).toBe('a');
    expect(transfersByPath(list, local).get(pathKey('/srv/a.txt'))).toBeUndefined();
  });

  it('prefers the first running transfer, else the last one', () => {
    const done = [tr('a', '/x', '/y', 'done'), tr('b', '/x', '/z', 'failed')];
    expect(transferAt(done, local, '/x')?.id).toBe('b');
    const mixed = [...done, tr('c', '/x', '/w', 'queued'), tr('d', '/x', '/v', 'running')];
    expect(transferAt(mixed, local, '/x')?.id).toBe('c');
  });
});
