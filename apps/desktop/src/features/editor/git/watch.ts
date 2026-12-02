// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * When git status is read: for the folder of an editor tab and the folders of its shown files,
 * when the tab shows, when the window gets focus, after a save, and every few seconds while the
 * tab is visible and the window has focus (less often on hosts).
 */
import { useEffect } from 'react';

import type { FsSource } from '@/lib/ipc';
import type { EditorTab } from '@/stores/app';

import { parentDir } from '../../sftp/paths';
import { docOfUri, onDocSaved } from '../documents';
import { openDocIds, sourceKey, useEditor } from '../store';
import { pruneBlame } from './blame';
import { pruneGutters } from './gutter';
import { knownNotRepo, refreshGit, refreshRepoOf, repoFor } from './status';

/** How often status is read while the tab is visible (milliseconds). */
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

/** The folders to read status for: the tab's folder and the folders of the shown files. */
function targets(root: EditorTab['root'], docIds: string[]): Target[] {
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

/** Reads git status for editor tab `tab` while it is `active`. */
export function useGitWatch(tab: EditorTab, docIds: string[], active: boolean): void {
  const key = JSON.stringify(docIds);
  useEffect(() => {
    if (!active) return;
    watchSaves();
    const ids = JSON.parse(key) as string[];
    const run = (poll: boolean) => {
      for (const t of targets(tab.root, ids)) {
        // Folders outside a repository are only looked at again on focus.
        if (poll && knownNotRepo(t.source, t.dir)) continue;
        const local = t.source.type === 'local';
        void refreshGit(t.source, t.dir, {
          minInterval: poll ? (local ? POLL_LOCAL : POLL_REMOTE) - 200 : 500,
        });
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
  }, [active, key, tab.root]);
}
