// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Folder listings of the file trees and file explorers, and keeping them up to date. Folders
 * on this device are watched by the core while something shows them (a tree's folder and its
 * open subfolders, not the whole tree; an explorer's folder), so files and folders that a
 * terminal, a build or another program creates, deletes, renames or makes executable show at
 * once. Folders on servers cannot be watched: their listings are read again every few seconds
 * while they are in view and the window has focus (see lib/windowFocus.ts), and when either
 * comes back. A folder that shows again (expanded again, or its tree opened again) is read
 * again: it was not watched meanwhile.
 */
import { useEffect, useId, useRef } from 'react';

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

/** What the watching components do when some of the folders they show changed, by owner. */
const listeners = new Map<string, (dirs: string[]) => void>();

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
      for (const listener of listeners.values()) listener(dirs);
    }).catch(() => undefined);
  })();
  return started;
}

/**
 * Watches folders `dirs` of `source` while the calling component shows them (only folders on
 * this device; nothing elsewhere). Their listings (`listingKey`) are read again when their
 * entries change; `onChange` hears which of them changed, for listings kept elsewhere.
 */
export function useFolderWatch(
  source: FsSource,
  dirs: readonly string[],
  onChange?: (dirs: string[]) => void,
): void {
  const owner = useId();
  const local = source.type === 'local';
  // The list changes identity on every render: key the effects with its content.
  const key = local ? JSON.stringify([...dirs].sort()) : '[]';
  const changed = useRef(onChange);
  useEffect(() => {
    changed.current = onChange;
  });
  useEffect(() => {
    if (key === '[]') return;
    const mine = new Set(JSON.parse(key) as string[]);
    listeners.set(owner, (all) => {
      const hit = all.filter((d) => mine.has(d));
      if (hit.length > 0) changed.current?.(hit);
    });
    return () => {
      listeners.delete(owner);
    };
  }, [owner, key]);
  useEffect(() => {
    if (!local || !isTauri()) return;
    let cancelled = false;
    // At once, so that nothing created right after the folder was listed goes unnoticed. The
    // owner's folders are replaced: only those that came or went are watched or let go, all of
    // them once it shows none.
    void start().then(() => {
      if (!cancelled)
        void commands.fsWatch(owner, JSON.parse(key) as string[]).catch(() => undefined);
    });
    return () => {
      cancelled = true;
    };
  }, [owner, key, local]);
  // Nothing more once the tree is gone (or shows a folder elsewhere).
  useEffect(() => {
    if (!local || !isTauri()) return;
    return () => {
      void start().then(() => commands.fsWatch(owner, []).catch(() => undefined));
    };
  }, [owner, local]);
}

/**
 * Calls `refresh` when `shown` turns true again: a listing that is not in view is not read
 * every few seconds, so it is read when it comes back into view.
 */
export function useRefreshWhenShown(shown: boolean, refresh: () => void): void {
  const latest = useRef(refresh);
  useEffect(() => {
    latest.current = refresh;
  });
  const was = useRef(shown);
  useEffect(() => {
    if (shown && !was.current) latest.current();
    was.current = shown;
  }, [shown]);
}
