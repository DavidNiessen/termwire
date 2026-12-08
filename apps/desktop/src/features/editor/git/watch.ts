// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * When git status is read: for a folder (an editor pane's, the project explorer's) and the
 * folders of the files shown, when they show, when the window gets focus, after a save, and
 * every few seconds while they are visible and the window has focus (less often on hosts).
 * Their repositories are also fetched in the background then, when that is on.
 */
import { useEffect } from 'react';

import type { FsSource } from '@/lib/ipc';
import type { FileRef } from '@/stores/app';

import { parentDir } from '../../sftp/paths';
import { docOfUri, onDocSaved } from '../documents';
import { openDocIds, sourceKey, useEditor } from '../store';
import { pruneBlame } from './blame';
import { pruneGutters } from './gutter';
import { autoFetch } from './remoteOps';
import { knownNotRepo, refreshGit, refreshRepoOf, repoFor } from './status';

/** How often status is read while it is visible (milliseconds). */
const POLL_LOCAL = 3_000;
const POLL_REMOTE = 10_000;

let savedHook = false;

/** Refreshes the repository of a file after it was saved (once for the whole app). */
function watchSaves(): void {
  if (savedHook) return;
  savedHook = true;
  onDocSaved((model) => {
    const id = docOfUri(model.uri);
    const ref = id ? useEditor.getState().docs[id]?.ref : null;
    if (!ref) return;
    if (repoFor(ref.source, ref.path)) refreshRepoOf(ref.source, ref.path);
    else void refreshGit(ref.source, parentDir(ref.path) ?? ref.path, { force: true });
  });
}

interface Target {
  source: FsSource;
  dir: string;
}

/** The folders to read status for: `root` and the folders of the shown files. */
function targets(root: FileRef | null, docIds: string[]): Target[] {
  const docs = useEditor.getState().docs;
  const out = new Map<string, Target>();
  const add = (source: FsSource, dir: string) => {
    // A folder inside a known repository: read the repository's root once.
    const repo = repoFor(source, dir);
    const d = repo ? repo.status.root : dir;
    out.set(`${sourceKey(source)}\n${d}`, { source, dir: d });
  };
  if (root) add(root.source, root.path);
  for (const id of docIds) {
    const ref = docs[id]?.ref;
    if (!ref) continue;
    const dir = parentDir(ref.path);
    if (dir) add(ref.source, dir);
  }
  return [...out.values()];
}

/** Reads git status for folder `root` and documents `docIds` while `active`. */
export function useGitWatch(root: FileRef | null, docIds: string[], active: boolean): void {
  // Document ids hold a newline (source and path): key the effect with JSON.
  const key = JSON.stringify(docIds);
  const rootKey = root ? `${sourceKey(root.source)}\n${root.path}` : '';
  useEffect(() => {
    if (!active) return;
    watchSaves();
    const ids = JSON.parse(key) as string[];
    const run = (poll: boolean) => {
      for (const t of targets(root, ids)) {
        // Folders outside a repository are only looked at again on focus.
        if (poll && knownNotRepo(t.source, t.dir)) continue;
        const local = t.source.type === 'local';
        void refreshGit(t.source, t.dir, {
          minInterval: poll ? (local ? POLL_LOCAL : POLL_REMOTE) - 200 : 500,
        });
        // Fetches in the background when that is on (every few minutes at most).
        autoFetch(t.source, t.dir);
      }
    };
    run(false);
    const open = openDocIds();
    pruneGutters(open);
    pruneBlame(open);
    const onFocus = () => run(false);
    window.addEventListener('focus', onFocus);
    const timer = setInterval(() => {
      if (document.hasFocus() && document.visibilityState === 'visible') run(true);
    }, POLL_LOCAL);
    return () => {
      window.removeEventListener('focus', onFocus);
      clearInterval(timer);
    };
    // `rootKey` stands for `root` (a new object on every render).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, key, rootKey]);
}
