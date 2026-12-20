// SPDX-License-Identifier: GPL-3.0-or-later
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FsSource } from '@/lib/ipc';

const fsWatch = vi.fn<(owner: string, dirs: string[]) => Promise<void>>(() => Promise.resolve());
const fsWatchReset = vi.fn(() => Promise.resolve());
let changed: ((dirs: string[]) => void) | null = null;
const invalidate = vi.fn<(filters: { queryKey: readonly unknown[]; exact?: boolean }) => void>();

vi.mock('@/lib/ipc', () => ({
  commands: {
    fsWatch: (owner: string, dirs: string[]) => fsWatch(owner, dirs),
    fsWatchReset: () => fsWatchReset(),
  },
  isTauri: () => true,
  onFsChanged: (cb: (dirs: string[]) => void) => {
    changed = cb;
    return Promise.resolve(() => undefined);
  },
}));
vi.mock('@/lib/queries', () => ({
  queryClient: {
    invalidateQueries: (f: { queryKey: readonly unknown[]; exact?: boolean }) => {
      invalidate(f);
      return Promise.resolve();
    },
  },
}));
vi.mock('../editor/store', () => ({
  sourceKey: (s: FsSource) => (s.type === 'remote' ? `remote:${s.hostId}` : s.type),
}));

const { listingKey, useFolderWatch } = await import('./listing');

const local: FsSource = { type: 'local' };
const remote: FsSource = { type: 'remote', hostId: 'h1' };

beforeEach(() => {
  fsWatch.mockClear();
  invalidate.mockClear();
});

describe('watching the folders a tree shows', () => {
  it('watches folders on this device while shown, and lets them go after', async () => {
    const { rerender, unmount } = renderHook(({ dirs }) => useFolderWatch(local, dirs), {
      initialProps: { dirs: ['/w/site', '/w/site/src'] },
    });
    await waitFor(() => expect(fsWatch).toHaveBeenCalledTimes(1));
    const owner = fsWatch.mock.calls[0]?.[0] ?? '';
    expect(fsWatch).toHaveBeenLastCalledWith(owner, ['/w/site', '/w/site/src']);
    expect(fsWatchReset).toHaveBeenCalledOnce();

    // The same folders in another order: nothing to tell.
    rerender({ dirs: ['/w/site/src', '/w/site'] });
    // A folder opened: the owner's folders are replaced.
    rerender({ dirs: ['/w/site', '/w/site/src', '/w/site/src/lib'] });
    await waitFor(() => expect(fsWatch).toHaveBeenCalledTimes(2));
    expect(fsWatch).toHaveBeenLastCalledWith(owner, ['/w/site', '/w/site/src', '/w/site/src/lib']);

    unmount();
    await waitFor(() => expect(fsWatch).toHaveBeenLastCalledWith(owner, []));
  });

  it('lets every folder go once a tree on this device shows none', async () => {
    const { rerender } = renderHook(({ dirs }) => useFolderWatch(local, dirs), {
      initialProps: { dirs: ['/w/site'] as string[] },
    });
    await waitFor(() => expect(fsWatch).toHaveBeenCalledWith(expect.any(String), ['/w/site']));
    const owner = fsWatch.mock.lastCall?.[0] ?? '';
    rerender({ dirs: [] });
    await waitFor(() => expect(fsWatch).toHaveBeenLastCalledWith(owner, []));
  });

  it('does not watch folders on servers', async () => {
    renderHook(() => useFolderWatch(remote, ['/srv/app']));
    await new Promise((r) => setTimeout(r, 20));
    expect(fsWatch).not.toHaveBeenCalled();
  });

  it('reads the listings of changed folders again', async () => {
    renderHook(() => useFolderWatch(local, ['/w/site']));
    await waitFor(() => expect(changed).not.toBeNull());
    changed?.(['/w/site', '/w/other']);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: listingKey(local, '/w/site'),
      exact: true,
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: listingKey(local, '/w/other'),
      exact: true,
    });
  });

  it('tells a component which of its folders changed, until it is gone', async () => {
    const heard = vi.fn<(dirs: string[]) => void>();
    const { rerender, unmount } = renderHook(
      ({ dirs }) => useFolderWatch(local, dirs, (d) => heard(d)),
      { initialProps: { dirs: ['/home/you'] } },
    );
    await waitFor(() => expect(changed).not.toBeNull());
    changed?.(['/w/other']);
    expect(heard).not.toHaveBeenCalled();
    changed?.(['/home/you', '/w/other']);
    expect(heard).toHaveBeenLastCalledWith(['/home/you']);
    // It shows another folder now.
    rerender({ dirs: ['/home/you/Downloads'] });
    changed?.(['/home/you']);
    expect(heard).toHaveBeenCalledTimes(1);
    changed?.(['/home/you/Downloads']);
    expect(heard).toHaveBeenLastCalledWith(['/home/you/Downloads']);
    unmount();
    changed?.(['/home/you/Downloads']);
    expect(heard).toHaveBeenCalledTimes(2);
  });
});
