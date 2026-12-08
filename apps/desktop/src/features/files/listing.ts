// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Folder listings of the file trees, and keeping them up to date. Folders on this device are
 * watched by the core while a tree shows them (the folder itself and its open subfolders, not
 * the whole tree), so files that a terminal, a build or another program creates, deletes,
 * renames or makes executable show at once. Folders on servers cannot be watched: their
 * listings are read again every few seconds while the window has focus, and when it gets it.
 */
import { useEffect, useId } from 'react';

import { commands, isTauri, onFsChanged, type FsSource } from '@/lib/ipc';
import { queryClient } from '@/lib/queries';

import { sourceKey } from '../editor/store';

/** How often listings of folders on servers are read again while shown (milliseconds). */
export const REMOTE_REFRESH = 10_000;

/** The query key of a folder listing (shared by every tree). */
export function listingKey(source: FsSource, path: string) {
  return ['fs', sourceKey(source), path] as const;
}

const LOCAL: FsSource = { type: 'local' };

let started: Promise<void> | null = null;

/**
 * Listens for changes once for the whole app, after forgetting what this window watched
 * before it was loaded again.
 */
function start(): Promise<void> {
  started ??= (async () => {
    await commands.fsWatchReset().catch(() => undefined);
    await onFsChanged((dirs) => {
      for (const dir of dirs)
        void queryClient.invalidateQueries({ queryKey: listingKey(LOCAL, dir), exact: true });
    }).catch(() => undefined);
  })();
  return started;
}

/**
 * Watches folders `dirs` of `source` while the calling component shows them (only folders on
 * this device; nothing elsewhere). Their listings are read again when their entries change.
 */
export function useFolderWatch(source: FsSource, dirs: readonly string[]): void {
  const owner = useId();
  const local = source.type === 'local';
  // The list changes identity on every render: key the effect with its content.
  const key = local ? JSON.stringify([...dirs].sort()) : '[]';
  useEffect(() => {
    if (key === '[]' || !isTauri()) return;
    let cancelled = false;
    // At once, so that nothing created right after the folder was listed goes unnoticed. The
    // owner's folders are replaced: only those that came or went are watched or let go.
    void start().then(() => {
      if (!cancelled)
        void commands.fsWatch(owner, JSON.parse(key) as string[]).catch(() => undefined);
    });
    return () => {
      cancelled = true;
    };
  }, [owner, key]);
  // Nothing more once the tree is gone (or shows a folder elsewhere).
  useEffect(() => {
    if (!local || !isTauri()) return;
    return () => {
      void start().then(() => commands.fsWatch(owner, []).catch(() => undefined));
    };
  }, [owner, local]);
}
