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
import { joinRepoPath, normPath, refreshGit, type Repo } from './status';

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
 * open files (git should see what you see); `false` when it failed or did not run.
 */
async function run(repo: Repo, action: () => Promise<unknown>): Promise<boolean> {
  if (useGitBusy.getState().busy[repo.key]) return false;
  setBusy(repo.key, true);
  try {
    await autoSaveDocs(docsOf(repo, ['']));
    await action();
    return true;
  } catch (e) {
    toast.error(errorMessage(e));
    return false;
  } finally {
    await refreshGit(repo.source, repo.status.root, { force: true });
    setBusy(repo.key, false);
  }
}

export function stageFiles(repo: Repo, files: GitFile[]): Promise<boolean> {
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
