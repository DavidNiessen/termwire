// SPDX-License-Identifier: GPL-3.0-or-later
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FsSource, GitChanged, GitStatus } from '@/lib/ipc';

const gitWatch = vi.fn<(owner: string, roots: string[]) => Promise<void>>(() => Promise.resolve());
const gitWatchReset = vi.fn(() => Promise.resolve());
const gitStatus = vi.fn<(source: FsSource, path: string) => Promise<GitStatus | null>>();
let changed: ((e: GitChanged) => void) | null = null;
const invalidate = vi.fn<(filters: { queryKey: readonly unknown[] }) => void>();

vi.mock('@/lib/ipc', () => ({
  commands: {
    gitWatch: (owner: string, roots: string[]) => gitWatch(owner, roots),
    gitWatchReset: () => gitWatchReset(),
    gitStatus: (source: FsSource, path: string) => gitStatus(source, path),
  },
  isTauri: () => true,
  onGitChanged: (cb: (e: GitChanged) => void) => {
    changed = cb;
    return Promise.resolve(() => undefined);
  },
}));
vi.mock('@/lib/queries', () => ({
  queryClient: {
    invalidateQueries: (f: { queryKey: readonly unknown[] }) => {
      invalidate(f);
      return Promise.resolve();
    },
  },
}));
vi.mock('../store', () => ({
  sourceKey: (s: FsSource) => (s.type === 'remote' ? `remote:${s.hostId}` : s.type),
  openDocIds: () => [],
  useEditor: { getState: () => ({ docs: {} }) },
}));
vi.mock('../documents', () => ({ docOfUri: () => null, onDocSaved: () => undefined }));
vi.mock('./blame', () => ({ pruneBlame: () => undefined }));
vi.mock('./gutter', () => ({ pruneGutters: () => undefined }));
vi.mock('./remoteOps', () => ({ autoFetch: () => undefined }));

const { useGitWatch } = await import('./watch');
const { resetGit, useGit, branchesKey, historyKey } = await import('./status');

const local: FsSource = { type: 'local' };
const remote: FsSource = { type: 'remote', hostId: 'h1' };

function status(root: string, commit = 'abc1234'): GitStatus {
  return {
    root,
    branch: 'main',
    commit,
    upstream: 'origin/main',
    ahead: 0,
    behind: 0,
    files: [],
    truncated: false,
    operation: null,
  };
}

beforeEach(() => {
  resetGit();
  gitWatch.mockClear();
  gitStatus.mockReset();
  invalidate.mockClear();
});

describe('watching repositories on this device', () => {
  it('watches the repository a view shows while it shows, and lets it go after', async () => {
    gitStatus.mockResolvedValue(status('/w/site'));
    const { rerender, unmount } = renderHook(
      ({ active }) => useGitWatch({ source: local, path: '/w/site/src' }, [], active),
      { initialProps: { active: true } },
    );
    await waitFor(() => expect(gitWatch).toHaveBeenLastCalledWith(expect.any(String), ['/w/site']));
    const owner = gitWatch.mock.lastCall?.[0];
    expect(gitWatchReset).toHaveBeenCalledOnce();

    // Hidden: nothing is watched for it.
    rerender({ active: false });
    await waitFor(() => expect(gitWatch).toHaveBeenLastCalledWith(owner, []));
    rerender({ active: true });
    await waitFor(() => expect(gitWatch).toHaveBeenLastCalledWith(owner, ['/w/site']));
    unmount();
    await waitFor(() => expect(gitWatch).toHaveBeenLastCalledWith(owner, []));
  });

  it('does not watch repositories on servers', async () => {
    gitStatus.mockResolvedValue(status('/srv/app'));
    renderHook(() => useGitWatch({ source: remote, path: '/srv/app' }, [], true));
    await waitFor(() => expect(Object.keys(useGit.getState().repos)).toHaveLength(1));
    expect(gitWatch.mock.calls.every(([, roots]) => roots.length === 0)).toBe(true);
  });

  it('reads the status of a repository that changed, and its history when refs moved', async () => {
    gitStatus.mockResolvedValue(status('/w/site'));
    renderHook(() => useGitWatch({ source: local, path: '/w/site' }, [], true));
    await waitFor(() => expect(gitWatch).toHaveBeenLastCalledWith(expect.any(String), ['/w/site']));
    const key = Object.keys(useGit.getState().repos)[0] ?? '';
    const tell = changed;
    if (!tell) throw new Error('not listening');

    // A file changed: the status only.
    gitStatus.mockClear();
    tell({ root: '/w/site', refs: false });
    await waitFor(() => expect(gitStatus).toHaveBeenCalledWith(local, '/w/site'));
    expect(invalidate).not.toHaveBeenCalled();

    // A commit in a terminal: history and branches too.
    gitStatus.mockResolvedValue(status('/w/site', 'def5678'));
    tell({ root: '/w/site', refs: true });
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: historyKey(key) }));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: branchesKey(key) });
    // Once: the moved commit is not read again on top.
    expect(invalidate.mock.calls.filter(([f]) => f.queryKey[0] === 'gitLog')).toHaveLength(1);

    // A repository nobody shows: nothing.
    gitStatus.mockClear();
    tell({ root: '/w/other', refs: true });
    await new Promise((r) => setTimeout(r, 10));
    expect(gitStatus).not.toHaveBeenCalled();
  });

  it('reads history again when a status shows that refs moved elsewhere', async () => {
    gitStatus.mockResolvedValue(status('/srv/app'));
    const { refreshGit } = await import('./status');
    await refreshGit(remote, '/srv/app', { force: true });
    expect(invalidate).not.toHaveBeenCalled();
    // Unchanged: nothing more.
    await refreshGit(remote, '/srv/app', { force: true });
    expect(invalidate).not.toHaveBeenCalled();
    // Someone committed on the server.
    gitStatus.mockResolvedValue(status('/srv/app', 'def5678'));
    await refreshGit(remote, '/srv/app', { force: true });
    const key = Object.keys(useGit.getState().repos)[0] ?? '';
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: historyKey(key) }));
  });
});
