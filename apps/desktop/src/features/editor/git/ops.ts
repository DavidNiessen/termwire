// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * What the Changes view writes: staging, unstaging and discarding files, and committing. One
 * action runs per repository at a time; each reads the status again when it is done, errors
 * show as toasts, and discarding asks first (untracked files are deleted).
 */
import { toast } from 'sonner';
import { create } from 'zustand';

import { askConfirm } from '@/components/ask';
import { commands, errorMessage, type GitFile } from '@/lib/ipc';
import i18n from '@/lib/i18n';

import { autoSaveDocs, checkOnDisk } from '../documents';
import { sourceKey, useEditor } from '../store';
import { joinRepoPath, normPath, refreshAfterGit, type Repo } from './status';

/** Repositories (by key) an action is running in. */
export const useGitBusy = create<{ busy: Record<string, boolean> }>()(() => ({ busy: {} }));

export function setBusy(key: string, on: boolean): void {
  useGitBusy.setState((s) => ({
    busy: on
      ? { ...s.busy, [key]: true }
      : Object.fromEntries(Object.entries(s.busy).filter(([k]) => k !== key)),
  }));
}

/**
 * The paths to hand to git for changes `files`: their paths, and for staged renames the old
 * path too (unstaging a rename puts both back).
 */
export function changePaths(files: GitFile[], staged: boolean): string[] {
  const out = new Set<string>();
  for (const f of files) {
    out.add(f.path);
    if (staged && f.origPath && f.staged === 'renamed') out.add(f.origPath);
  }
  return [...out];
}

/**
 * Runs `action` in `repo` (unless one is running), after auto save has saved the repository's
 * open files (git should see what you see); `false` when it failed or did not run. With
 * `writes` (a merge, rebase…), open files follow the disk afterwards.
 */
export async function runInRepo(
  repo: Repo,
  action: () => Promise<unknown>,
  opts: { writes?: boolean } = {},
): Promise<boolean> {
  return (await runForValue(repo, action, opts)) !== null;
}

/** [`runInRepo`], with what `action` resolved; `null` when it failed or did not run. */
export async function runForValue<T>(
  repo: Repo,
  action: () => Promise<T>,
  opts: { writes?: boolean } = {},
): Promise<{ value: T } | null> {
  if (useGitBusy.getState().busy[repo.key]) return null;
  setBusy(repo.key, true);
  try {
    await autoSaveDocs(docsOf(repo, ['']));
    return { value: await action() };
  } catch (e) {
    toast.error(errorMessage(e));
    return null;
  } finally {
    await refreshAfterGit(repo);
    setBusy(repo.key, false);
    if (opts.writes) await checkOnDisk(docsOf(repo, ['']));
  }
}

const run = runInRepo;

/** Whether `text` still has git's conflict markers (`<<<<<<<`, `>>>>>>>` lines). */
export function hasConflictMarkers(text: string): boolean {
  return /^<{7}( |$)/m.test(text) && /^>{7}( |$)/m.test(text);
}

/**
 * Of the conflicted `files`, those whose text (as saved) still has conflict markers (at most
 * the first 20 looked at).
 */
async function withMarkers(repo: Repo, files: GitFile[]): Promise<string[]> {
  const conflicted = files.filter((f) => f.unstaged === 'conflicted').slice(0, 20);
  const found: string[] = [];
  for (const f of conflicted) {
    const file = await commands
      .fsReadText(repo.source, joinRepoPath(repo.status.root, f.path), 4 * 1024 * 1024)
      .catch(() => null);
    if (file?.text && hasConflictMarkers(file.text)) found.push(f.path);
  }
  return found;
}

/**
 * Stages `files`. Staging a conflicted file marks it resolved: when one still has conflict
 * markers, asks first.
 */
export async function stageFiles(repo: Repo, files: GitFile[]): Promise<boolean> {
  if (files.some((f) => f.unstaged === 'conflicted')) {
    await autoSaveDocs(
      docsOf(
        repo,
        files.map((f) => f.path),
      ),
    );
    const marked = await withMarkers(repo, files);
    if (marked.length > 0) {
      const t = i18n.t.bind(i18n);
      const ok = await askConfirm({
        title: t('git.markersTitle', { count: marked.length }),
        description: t('git.markersBody', { files: marked.join(', ') }),
        confirm: t('git.markersStage'),
      });
      if (!ok) return false;
    }
  }
  return run(repo, () =>
    commands.gitStage(repo.source, repo.status.root, changePaths(files, false)),
  );
}

export function unstageFiles(repo: Repo, files: GitFile[]): Promise<boolean> {
  return run(repo, () =>
    commands.gitUnstage(repo.source, repo.status.root, changePaths(files, true)),
  );
}

/** The open documents of the repository's files `paths` (relative to its root; `''`: all). */
export function docsOf(repo: Repo, paths: string[]): string[] {
  const sk = sourceKey(repo.source);
  const wanted = paths.map((p) => normPath(joinRepoPath(repo.status.root, p)));
  return Object.values(useEditor.getState().docs)
    .filter((d) => {
      if (!d.ref || sourceKey(d.ref.source) !== sk) return false;
      const p = normPath(d.ref.path);
      return wanted.some((w) => p === w || p.startsWith(`${w}/`));
    })
    .map((d) => d.id);
}

/** Discards the working tree changes of `files` after asking. */
export async function discardFiles(repo: Repo, files: GitFile[]): Promise<boolean> {
  if (files.length === 0) return false;
  const t = i18n.t.bind(i18n);
  const first = files[0];
  const untracked = files.filter((f) => f.unstaged === 'untracked').length;
  const ok = await askConfirm({
    title:
      files.length === 1 && first
        ? t('git.discardOne', { name: first.path.replace(/\/$/, '').split('/').pop() })
        : t('git.discardCount', { count: files.length }),
    description:
      untracked > 0 ? t('git.discardUntrackedBody', { count: untracked }) : t('git.discardBody'),
    confirm: untracked === files.length ? t('common.delete') : t('git.discard'),
    danger: true,
  });
  if (!ok) return false;
  const paths = files.map((f) => f.path);
  const done = await run(repo, () => commands.gitDiscard(repo.source, repo.status.root, paths));
  // Open files show what is on disk now.
  await checkOnDisk(docsOf(repo, paths));
  return done;
}

/** Commits what is staged (or amends the last commit); `true` when it did. */
export async function commitStaged(repo: Repo, message: string, amend: boolean): Promise<boolean> {
  let hash = '';
  const done = await run(repo, async () => {
    hash = await commands.gitCommit(repo.source, repo.status.root, message, amend);
  });
  if (done) toast.success(i18n.t(amend ? 'git.amended' : 'git.committed', { commit: hash }));
  return done;
}
