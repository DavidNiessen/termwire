// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it, vi } from 'vitest';

import type { FsSource, GitStatus } from '@/lib/ipc';

const gitStatus = vi.fn<(source: FsSource, path: string) => Promise<GitStatus | null>>();

vi.mock('@/lib/ipc', () => ({
  commands: { gitStatus: (source: FsSource, path: string) => gitStatus(source, path) },
}));
vi.mock('@/lib/queries', () => ({
  queryClient: { invalidateQueries: () => Promise.resolve() },
}));
vi.mock('../store', () => ({ sourceKey: (s: FsSource) => s.type }));

const { refreshGit, useGit } = await import('./status');

const local: FsSource = { type: 'local' };
const status = (files: GitStatus['files']): GitStatus => ({
  root: '/r',
  branch: 'main',
  commit: 'abc1234',
  upstream: null,
  ahead: null,
  behind: null,
  files,
  truncated: false,
  operation: null,
});
const file = { path: 'a.ts', origPath: null, staged: null, unstaged: 'modified', conflict: null };

describe('refreshGit', () => {
  it('keeps the state when the status read again is unchanged', async () => {
    gitStatus.mockResolvedValue(status([file] as GitStatus['files']));
    await refreshGit(local, '/r/src', { force: true });
    const first = useGit.getState();
    expect(Object.keys(first.repos)).toEqual(['local\n/r']);
    const listener = vi.fn();
    const off = useGit.subscribe(listener);
    gitStatus.mockResolvedValue(status([file] as GitStatus['files']));
    await refreshGit(local, '/r/src', { force: true });
    expect(useGit.getState()).toBe(first);
    expect(listener).not.toHaveBeenCalled();
    // A change is taken.
    gitStatus.mockResolvedValue(status([]));
    await refreshGit(local, '/r/src', { force: true });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(useGit.getState().repos['local\n/r']?.status.files).toEqual([]);
    off();
  });
});
