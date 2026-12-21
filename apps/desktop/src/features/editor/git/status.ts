// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Git status for the editor: the repositories the open folders and files are in, their
 * branch and changed files, and how a file or folder is decorated (a letter and colour like
 * VS Code). Status is read on demand (`refreshGit`) and kept per repository; answers to older
 * requests than the newest one for the same folder are dropped.
 */
import { create } from 'zustand';

import { commands, type FsSource, type GitChange, type GitFile, type GitStatus } from '@/lib/ipc';
import { queryClient } from '@/lib/queries';

import { sourceKey } from '../store';

export type GitTone = 'success' | 'warning' | 'danger' | 'info';

export interface GitDecoration {
  /** `M`, `A`, `U`, `D`, `R`, `C`, `T` (files), or `null` for a folder with changes inside. */
  letter: string | null;
  tone: GitTone;
  change: GitChange;
}

export interface Repo {
  key: string;
  source: FsSource;
  status: GitStatus;
  /** Changed files by normalized absolute path. */
  files: Map<string, GitFile>;
  /** Folders with changes inside, by normalized absolute path, and the strongest tone. */
  dirs: Map<string, GitTone>;
  /** Untracked folders (everything inside is untracked), normalized absolute paths. */
  untracked: string[];
}

interface GitState {
  repos: Record<string, Repo>;
  /** Folder asked about (`sourceKey\npath`) → its repository key, or `null`: no repository. */
  folders: Record<string, string | null>;
}

export const useGit = create<GitState>()(() => ({ repos: {}, folders: {} }));

/** A path with `/` separators and no trailing separator (`/` itself becomes ``). */
export function normPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '');
}

function isInside(dir: string, path: string): boolean {
  return path === dir || path.startsWith(`${dir}/`);
}

/** The absolute path of `rel` (relative to `root`, `/` separators) spelled like `root`. */
export function joinRepoPath(root: string, rel: string): string {
  const windows = root.includes('\\') && !root.includes('/');
  const sep = windows ? '\\' : '/';
  const r = rel.replace(/\/$/, '');
  const base = root.endsWith(sep) ? root : `${root}${sep}`;
  return `${base}${windows ? r.replace(/\//g, '\\') : r}`;
}

const CHANGE: Record<GitChange, { letter: string; tone: GitTone; rank: number }> = {
  conflicted: { letter: 'C', tone: 'danger', rank: 6 },
  deleted: { letter: 'D', tone: 'danger', rank: 5 },
  modified: { letter: 'M', tone: 'warning', rank: 4 },
  typeChanged: { letter: 'T', tone: 'warning', rank: 4 },
  renamed: { letter: 'R', tone: 'success', rank: 3 },
  added: { letter: 'A', tone: 'success', rank: 3 },
  copied: { letter: 'A', tone: 'success', rank: 3 },
  untracked: { letter: 'U', tone: 'success', rank: 2 },
};

/** The change a file shows: the working tree's, else the staged one. */
export function shownChange(f: GitFile): GitChange | null {
  return f.unstaged ?? f.staged;
}

export function changeLetter(c: GitChange): string {
  return CHANGE[c].letter;
}

export function changeTone(c: GitChange): GitTone {
  return CHANGE[c].tone;
}

const TONE_RANK: Record<GitTone, number> = { danger: 3, warning: 2, success: 1, info: 0 };

/** Indexes a status: changed files and the folders above them. */
/** The key of the repository at `root` of `source` (`Repo.key`). */
function repoKeyOf(source: FsSource, root: string): string {
  return `${sourceKey(source)}\n${normPath(root)}`;
}

export function buildRepo(source: FsSource, status: GitStatus): Repo {
  const root = normPath(status.root);
  const files = new Map<string, GitFile>();
  const dirs = new Map<string, GitTone>();
  const untracked: string[] = [];
  for (const f of status.files) {
    const abs = `${root}/${f.path.replace(/\/$/, '')}`;
    const change = shownChange(f);
    if (!change) continue;
    if (f.path.endsWith('/')) untracked.push(abs);
    else files.set(abs, f);
    const tone = changeTone(change);
    // Every folder from the file's (or untracked folder's) parent up to the root.
    for (let d = abs.slice(0, abs.lastIndexOf('/')); d.length >= root.length;) {
      const had = dirs.get(d);
      if (!had || TONE_RANK[tone] > TONE_RANK[had]) dirs.set(d, tone);
      if (d === root) break;
      d = d.slice(0, d.lastIndexOf('/'));
    }
    if (f.path.endsWith('/')) dirs.set(abs, 'success');
  }
  return {
    key: repoKeyOf(source, root),
    source,
    status,
    files,
    dirs,
    untracked,
  };
}

/** The repository (known so far) that `path` of `source` is in. */
export function repoFor(
  source: FsSource,
  path: string,
  repos = useGit.getState().repos,
): Repo | null {
  const sk = sourceKey(source);
  const p = normPath(path);
  let best: Repo | null = null;
  for (const r of Object.values(repos)) {
    if (sourceKey(r.source) !== sk) continue;
    const root = normPath(r.status.root);
    if (!isInside(root, p)) continue;
    if (!best || root.length > normPath(best.status.root).length) best = r;
  }
  return best;
}

/** How the explorer and tabs show `path` (a file, or a folder with `dir`). */
export function decorationFor(repo: Repo | null, path: string, dir: boolean): GitDecoration | null {
  if (!repo) return null;
  const p = normPath(path);
  if (repo.untracked.some((u) => isInside(u, p)))
    return { letter: dir ? null : 'U', tone: 'success', change: 'untracked' };
  if (dir) {
    const tone = repo.dirs.get(p);
    return tone ? { letter: null, tone, change: 'modified' } : null;
  }
  const f = repo.files.get(p);
  const change = f ? shownChange(f) : null;
  return change ? { letter: changeLetter(change), tone: changeTone(change), change } : null;
}

/** The decoration of file `ref` (re-renders only when it changes). */
export function useFileDecoration(
  ref: { source: FsSource; path: string } | null,
): GitDecoration | null {
  const key = useGit((s) => {
    if (!ref) return '';
    const d = decorationFor(repoFor(ref.source, ref.path, s.repos), ref.path, false);
    return d ? `${d.letter ?? ''}\t${d.tone}\t${d.change}` : '';
  });
  if (!key) return null;
  const [letter = '', tone, change] = key.split('\t');
  return { letter: letter || null, tone: tone as GitTone, change: change as GitChange };
}

/** The status of file `path` (`null`: unchanged or not in a known repository). */
export function fileStatus(repo: Repo | null, path: string): GitFile | null {
  if (!repo) return null;
  const p = normPath(path);
  const f = repo.files.get(p);
  if (f) return f;
  if (repo.untracked.some((u) => isInside(u, p)))
    return {
      path: p.slice(normPath(repo.status.root).length + 1),
      origPath: null,
      staged: null,
      unstaged: 'untracked',
      conflict: null,
    };
  return null;
}

// --- Reading status ---------------------------------------------------------------------------

const generation = new Map<string, number>();
const running = new Map<string, Promise<void>>();
const lastRun = new Map<string, number>();
/**
 * Repositories whose branches, stashes, tags, remotes and history are being read again, and
 * by how many callers at once.
 */
const reloading = new Map<string, number>();

function folderKey(source: FsSource, dir: string): string {
  return `${sourceKey(source)}\n${normPath(dir) || '/'}`;
}

/**
 * Reads the status of the repository folder `dir` is in. Without `force`, does nothing while a
 * read for the same folder is running or ran less than `minInterval` ms ago.
 */
export function refreshGit(
  source: FsSource,
  dir: string,
  opts: { force?: boolean; minInterval?: number } = {},
): Promise<void> {
  const key = folderKey(source, dir);
  const busy = running.get(key);
  if (busy && !opts.force) return busy;
  if (!opts.force && Date.now() - (lastRun.get(key) ?? 0) < (opts.minInterval ?? 0))
    return Promise.resolve();
  const gen = (generation.get(key) ?? 0) + 1;
  generation.set(key, gen);
  lastRun.set(key, Date.now());
  const p = commands
    .gitStatus(source, dir)
    .then((status) => {
      if (generation.get(key) !== gen) return;
      applyStatus(key, source, status);
    })
    .catch(() => {
      // Git failed (timeout, connection lost): keep what is known.
    })
    .finally(() => {
      if (running.get(key) === p) running.delete(key);
    });
  running.set(key, p);
  return p;
}

/**
 * Whether refs moved between status `old` and `now` of a repository: a commit, a checkout, a
 * reset, a fetch or pull (the upstream moved), a new upstream. Its history and branches are
 * then read again too, whoever moved them (a terminal, another program, a server's user).
 */
export function refsMoved(old: GitStatus, now: GitStatus): boolean {
  return (
    old.branch !== now.branch ||
    old.commit !== now.commit ||
    old.upstream !== now.upstream ||
    old.ahead !== now.ahead ||
    old.behind !== now.behind
  );
}

function applyStatus(key: string, source: FsSource, status: GitStatus | null): void {
  if (!status) {
    useGit.setState((s) =>
      s.folders[key] === null ? s : { folders: { ...s.folders, [key]: null } },
    );
    return;
  }
  const repoKey = repoKeyOf(source, status.root);
  const old = useGit.getState().repos[repoKey];
  const same = old !== undefined && JSON.stringify(old.status) === JSON.stringify(status);
  // (Read every few seconds: unchanged, the state stays the same, and nothing renders again.)
  const repo = same ? old : buildRepo(source, status);
  useGit.setState((s) =>
    s.repos[repoKey] === repo && s.folders[key] === repoKey
      ? s
      : {
          repos: s.repos[repoKey] === repo ? s.repos : { ...s.repos, [repoKey]: repo },
          folders: s.folders[key] === repoKey ? s.folders : { ...s.folders, [key]: repoKey },
        },
  );
  // Unless the app's own git command reads them again already.
  if (old && refsMoved(old.status, status) && !reloading.has(repo.key))
    void reloadQueries(repo.key);
}

/** Whether folder `dir` was found to be outside any repository. */
export function knownNotRepo(source: FsSource, dir: string): boolean {
  return useGit.getState().folders[folderKey(source, dir)] === null;
}

/** The repository folder `dir` was found in (`undefined`: not asked yet). */
export function repoOfFolder(
  source: FsSource,
  dir: string,
  s: GitState = useGit.getState(),
): Repo | null | undefined {
  const k = s.folders[folderKey(source, dir)];
  if (k === undefined) return undefined;
  return k === null ? null : (s.repos[k] ?? null);
}

/** The query key of the branches of the repository with key `repoKey`. */
export function branchesKey(repoKey: string): string[] {
  return ['gitBranches', repoKey];
}

/** The query key of the stashes of the repository with key `repoKey`. */
export function stashesKey(repoKey: string): string[] {
  return ['gitStashes', repoKey];
}

/** The query key of the tags of the repository with key `repoKey`. */
export function tagsKey(repoKey: string): string[] {
  return ['gitTags', repoKey];
}

/** The query key of the history (the commit graph) of the repository with key `repoKey`. */
export function historyKey(repoKey: string): string[] {
  return ['gitLog', repoKey];
}

/** The query key of the remotes of the repository with key `repoKey`. */
export function remotesKey(repoKey: string): string[] {
  return ['gitRemotes', repoKey];
}

/** Reads the branches, stashes, tags, remotes and history of repository `repoKey` again. */
function reloadQueries(repoKey: string): Promise<unknown> {
  return Promise.all(
    [branchesKey, stashesKey, tagsKey, historyKey, remotesKey].map((k) =>
      queryClient.invalidateQueries({ queryKey: k(repoKey) }),
    ),
  );
}

/**
 * Reads `repo` again after a git command ran in it (the app's, or one it was told about): its
 * status, branches, stashes, tags, remotes and history (which commands change without moving
 * HEAD, such as renaming, fetching or stashing).
 */
export async function refreshAfterGit(repo: Repo): Promise<void> {
  reloading.set(repo.key, (reloading.get(repo.key) ?? 0) + 1);
  try {
    await Promise.all([
      refreshGit(repo.source, repo.status.root, { force: true }),
      reloadQueries(repo.key),
    ]);
  } finally {
    const n = (reloading.get(repo.key) ?? 1) - 1;
    if (n > 0) reloading.set(repo.key, n);
    else reloading.delete(repo.key);
  }
}

/** Refreshes every known repository of `source` that contains `path` (after a save). */
export function refreshRepoOf(source: FsSource, path: string): void {
  const repo = repoFor(source, path);
  if (repo) void refreshGit(source, repo.status.root, { force: true });
}

/** Forgets everything (vault lock). */
export function resetGit(): void {
  generation.clear();
  running.clear();
  lastRun.clear();
  reloading.clear();
  useGit.setState({ repos: {}, folders: {} });
}
