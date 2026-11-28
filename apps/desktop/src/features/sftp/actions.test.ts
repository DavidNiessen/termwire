// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { copyInto, moveInto, removeEntries } from './actions';

// vi.mock calls are hoisted above the imports.
const m = vi.hoisted(() => ({
  fsList: vi.fn(),
  transferStart: vi.fn((..._args: unknown[]) => Promise.resolve(['1'])),
  fsMove: vi.fn(() => Promise.resolve({ moved: 1, skipped: [], failed: [] })),
  fsRemove: vi.fn(() => Promise.resolve(null)),
  askConflict: vi.fn(),
  askDelete: vi.fn(),
}));
vi.mock('@/lib/ipc', () => ({
  commands: {
    fsList: m.fsList,
    transferStart: m.transferStart,
    fsMove: m.fsMove,
    fsRemove: m.fsRemove,
  },
  errorMessage: (e: unknown) => String(e),
}));
vi.mock('@/lib/queries', () => ({ queryClient: { invalidateQueries: () => Promise.resolve() } }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('./SftpDialogs', () => ({ askConflict: m.askConflict, askDelete: m.askDelete }));

const LOCAL = { kind: 'local', path: null } as const;
const REMOTE = { kind: 'remote', hostId: 'h1', path: null } as const;
const listing = (names: string[]) => ({
  path: '/srv',
  entries: names.map((name) => ({ name, path: `/srv/${name}` })),
});

describe('upload and move planning', () => {
  beforeEach(() => {
    for (const f of Object.values(m)) f.mockClear();
  });

  it('queues without asking when no names clash', async () => {
    m.fsList.mockResolvedValue(listing(['other.txt']));
    const ok = await copyInto(LOCAL, ['C:\\me\\a.txt', 'C:\\me\\Photos'], REMOTE, '/srv');
    expect(ok).toBe(true);
    expect(m.askConflict).not.toHaveBeenCalled();
    expect(m.transferStart).toHaveBeenCalledWith(
      { type: 'local' },
      ['C:\\me\\a.txt', 'C:\\me\\Photos'],
      { type: 'remote', hostId: 'h1' },
      '/srv',
      'ask',
    );
  });

  it('asks about clashing names and passes the choice on', async () => {
    m.fsList.mockResolvedValue(listing(['a.txt', 'Photos']));
    m.askConflict.mockResolvedValue('overwrite');
    await copyInto(LOCAL, ['C:\\me\\a.txt', 'C:\\me\\b.txt', 'C:\\me\\Photos'], REMOTE, '/srv');
    expect(m.askConflict).toHaveBeenCalledWith(['a.txt', 'Photos'], 3, '/srv', true);
    expect(m.transferStart.mock.calls[0]?.[4]).toBe('overwrite');
  });

  it('compares remote names case-sensitively', async () => {
    m.fsList.mockResolvedValue(listing(['A.TXT']));
    await copyInto(LOCAL, ['/tmp/a.txt'], REMOTE, '/srv');
    expect(m.askConflict).not.toHaveBeenCalled();
  });

  it('does nothing when the conflict dialog is cancelled', async () => {
    m.fsList.mockResolvedValue(listing(['a.txt']));
    m.askConflict.mockResolvedValue(null);
    expect(await copyInto(LOCAL, ['/tmp/a.txt'], REMOTE, '/srv')).toBe(false);
    expect(m.transferStart).not.toHaveBeenCalled();
  });

  it('moves without an overwrite option', async () => {
    m.fsList.mockResolvedValue(listing(['a.txt']));
    m.askConflict.mockResolvedValue('keepBoth');
    await moveInto(REMOTE, ['/home/a.txt'], '/srv');
    expect(m.askConflict).toHaveBeenCalledWith(['a.txt'], 1, '/srv', false);
    expect(m.fsMove).toHaveBeenCalledWith(
      { type: 'remote', hostId: 'h1' },
      ['/home/a.txt'],
      '/srv',
      'keepBoth',
    );
  });

  it('deletes after a single confirmation', async () => {
    m.askDelete.mockResolvedValue(true);
    const e = (name: string, kind: 'file' | 'dir') =>
      ({ name, path: `/srv/${name}`, kind }) as never;
    await removeEntries(REMOTE, [e('a.txt', 'file'), e('logs', 'dir')]);
    expect(m.askDelete).toHaveBeenCalledTimes(1);
    expect(m.askDelete).toHaveBeenCalledWith(['a.txt', 'logs']);
    expect(m.fsRemove.mock.calls).toEqual([
      [{ type: 'remote', hostId: 'h1' }, '/srv/a.txt', false],
      [{ type: 'remote', hostId: 'h1' }, '/srv/logs', true],
    ]);
    m.askDelete.mockResolvedValue(false);
    m.fsRemove.mockClear();
    await removeEntries(REMOTE, [e('a.txt', 'file')]);
    expect(m.fsRemove).not.toHaveBeenCalled();
  });
});
