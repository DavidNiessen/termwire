// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * When git status is read: for a folder (an editor pane's, the project explorer's) and the
 * folders of the files shown, when they show, when the window gets focus, after a save, and
 * every few seconds while they are visible and the window has focus on hosts. Their
 * repositories are also fetched in the background then, when that is on.
 *
 * Repositories on this device are watched by the core while they show: what changes them
 * outside the app (a commit, checkout or stash in a terminal, files another program writes)
 * is read at once, even while the window is in the background, history and branches too when
 * refs moved. So they are read on a timer only rarely, in case the watcher missed something.
 */
import { useEffect, useId } from 'react';

import { commands, isTauri, onGitChanged, type FsSource, type GitChanged } from '@/lib/ipc';
import type { FileRef } from '@/stores/app';

import { parentDir } from '../../sftp/paths';
import { docOfUri, onDocSaved } from '../documents';
import { openDocIds, sourceKey, useEditor } from '../store';
import { pruneBlame } from './blame';
import { pruneGutters } from './gutter';
import { autoFetch } from './remoteOps';
import {
  knownNotRepo,
  normPath,
  refreshAfterGit,
  refreshGit,
  refreshRepoOf,
  repoFor,
  useGit,
  type Repo,
} from './status';

/** How often status is read while it is visible (milliseconds). */
const POLL_REMOTE = 10_000;
/** Repositories on this device, which the core watches (see above). */
const POLL_WATCHED = 30_000;
/** Repositories on this device where nothing watches them (outside the app). */
const POLL_LOCAL = 3_000;
/** How often the timer looks (each folder is read at its own interval above). */
const TICK = 3_000;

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

let changes: Promise<void> | null = null;

/**
 * Hears what changes the watched repositories (once for the whole app), after forgetting what
 * this window watched before it was loaded again.
 */
function watchChanges(): Promise<void> {
  changes ??= (async () => {
    await commands.gitWatchReset().catch(() => undefined);
    await onGitChanged(gitChanged).catch(() => undefined);
  })();
  return changes;
}

/** Reads a watched repository that changed again: everything when refs moved. */
export function gitChanged(e: GitChanged): void {
  const root = normPath(e.root);
  const repo = Object.values(useGit.getState().repos).find(
    (r) => r.source.type === 'local' && normPath(r.status.root) === root,
  );
  if (!repo) return;
  if (e.refs) void refreshAfterGit(repo);
  else void refreshGit(repo.source, repo.status.root, { force: true });
}

interface Target {
  source: FsSource;
  dir: string;
}

/** The folders to read status for: `root` and the folders of the shown files. */
function targets(
  root: FileRef | null,
  docIds: string[],
  repos: Record<string, Repo> = useGit.getState().repos,
): Target[] {
  const docs = useEditor.getState().docs;
  const out = new Map<string, Target>();
  const add = (source: FsSource, dir: string) => {
    // A folder inside a known repository: read the repository's root once.
    const repo = repoFor(source, dir, repos);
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

/** The roots of the repositories on this device that `root` and `docIds` are in, sorted. */
function localRoots(root: FileRef | null, docIds: string[], repos: Record<string, Repo>): string[] {
  const roots = new Set<string>();
  for (const t of targets(root, docIds, repos)) {
    if (t.source.type !== 'local') continue;
    const repo = repoFor(t.source, t.dir, repos);
    if (repo) roots.add(repo.status.root);
  }
  return [...roots].sort();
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
          minInterval: poll
            ? (local ? (isTauri() ? POLL_WATCHED : POLL_LOCAL) : POLL_REMOTE) - 200
            : 500,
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
    }, TICK);
    return () => {
      window.removeEventListener('focus', onFocus);
      clearInterval(timer);
    };
    // `rootKey` stands for `root` (a new object on every render).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, key, rootKey]);

  // The repositories on this device among them are watched while they show.
  const owner = useId();
  const roots = useGit((s) =>
    active ? JSON.stringify(localRoots(root, JSON.parse(key) as string[], s.repos)) : '[]',
  );
  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    // The owner's repositories are replaced: only those that came or went start or stop.
    void watchChanges().then(() => {
      if (!cancelled)
        void commands.gitWatch(owner, JSON.parse(roots) as string[]).catch(() => undefined);
    });
    return () => {
      cancelled = true;
    };
  }, [owner, roots]);
  // Nothing more once the view is gone.
  useEffect(() => {
    if (!isTauri()) return;
    return () => {
      void watchChanges().then(() => commands.gitWatch(owner, []).catch(() => undefined));
    };
  }, [owner]);
}
