// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Pull requests: the lists in the source control view, the pull request tab, and comparing the
 * files a pull request changes. Everything is read through the GitHub CLI (`github_pulls`,
 * `github_pull`…); file contents come from the local repository when it has the commits, else
 * from GitHub.
 */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { openUrl } from '@tauri-apps/plugin-opener';
import { toast } from 'sonner';

import {
  commands,
  errorMessage,
  type CheckState,
  type GitHubRepo,
  type PullDetail,
  type PullFile,
  type PullFiles,
  type PullFilter,
  type PullSummary,
} from '@/lib/ipc';
import i18n from '@/lib/i18n';
import { queryClient } from '@/lib/queries';

import { newSnapshot } from '../documents';
import { showDiff } from '../diff';
import { fileName, languageFor } from '../fileTypes';
import { openDoc } from '../open';
import { addDoc, updateDoc, useEditor, type PullTarget } from '../store';
import { shortHash } from '../git/format';
import type { Repo } from '../git/status';
import type { RepoOnGitHub } from './github';
import { pullUrl } from './remote';

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, opts);

/** Everything read about the pull requests of `repo` (refreshing it reads them all again). */
export const pullsKey = (repo: GitHubRepo) => ['githubPulls', repo.host, repo.owner, repo.name];

const listKey = (repo: GitHubRepo, filter: PullFilter, text: string) => [
  ...pullsKey(repo),
  'list',
  filter,
  text,
];

export const pullKey = (repo: GitHubRepo, number: number) => [...pullsKey(repo), 'pull', number];

const filesKey = (repo: GitHubRepo, number: number, head: string) => [
  ...pullKey(repo, number),
  'files',
  head,
];

/** The pull requests of `repo` that `filter` and the search `text` select. */
export function usePulls(repo: GitHubRepo | null, filter: PullFilter, text: string) {
  return useQuery({
    queryKey: repo ? listKey(repo, filter, text) : ['githubPulls', 'none'],
    queryFn: () =>
      repo ? commands.githubPulls(repo, filter, text) : Promise.reject(new Error('no repository')),
    enabled: Boolean(repo),
    staleTime: 60_000,
    retry: false,
    // While another filter or search loads, the list stays.
    placeholderData: keepPreviousData,
  });
}

export function usePull(target: PullTarget) {
  return useQuery({
    queryKey: pullKey(target.repo, target.number),
    queryFn: () => commands.githubPull(target.repo, target.number),
    staleTime: 30_000,
    retry: false,
  });
}

/** The files `pull` changes, read once its Files tab is shown. */
export function usePullFiles(target: PullTarget, pull: PullDetail | undefined, enabled: boolean) {
  return useQuery({
    queryKey: filesKey(target.repo, target.number, pull?.headOid ?? ''),
    queryFn: () =>
      pull
        ? commands.githubPullFiles(target.repo, target.number, pull.baseOid, pull.headOid)
        : Promise.reject(new Error('no repository')),
    enabled: enabled && Boolean(pull),
    staleTime: Infinity,
    retry: false,
  });
}

/** Reads the pull requests of `repo` again (lists and open tabs). */
export function refreshPulls(repo: GitHubRepo): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: pullsKey(repo) });
}

/** The document id of pull request `number` of `repo`. */
export function pullDocId(repo: GitHubRepo, number: number): string {
  return `pull:${repo.host}/${repo.owner}/${repo.name}#${String(number)}`;
}

export function pullTabName(number: number, title?: string): string {
  return title ? t('github.pr.tabName', { number, title }) : `#${String(number)}`;
}

/** The pull request `target` in a tab (beside pane `near`); `title` names it until it loads. */
export function openPull(near: string | undefined, target: PullTarget, title?: string): void {
  const id = pullDocId(target.repo, target.number);
  const existing = useEditor.getState().docs[id];
  if (!existing) {
    addDoc({
      id,
      ref: null,
      name: pullTabName(target.number, title),
      viewer: 'pull',
      diff: null,
      merge: null,
      pull: target,
      language: 'plaintext',
      state: 'ready',
      error: null,
      dirty: false,
      saving: false,
      version: null,
      encoding: 'utf8',
      eol: 'LF',
      readOnly: true,
      binary: false,
      tooLarge: false,
      size: null,
      changedOnDisk: false,
      deleted: false,
      reveal: null,
    });
  } else if (!existing.pull?.local && target.local) {
    // Opened again from a repository: it can now be checked out there.
    updateDoc(id, { pull: target });
  }
  openDoc(id, null, near ? { near } : {});
}

/** The pull request tab follows the title as GitHub has it. */
export function namePullTab(target: PullTarget, title: string): void {
  const id = pullDocId(target.repo, target.number);
  const name = pullTabName(target.number, title);
  if (useEditor.getState().docs[id]?.name !== name) updateDoc(id, { name });
}

/** A pull request target for `gh`'s repository, from local repository `repo` if given. */
export function pullTarget(gh: RepoOnGitHub, number: number, repo: Repo | null): PullTarget {
  return {
    repo: gh.repo,
    number,
    local: repo ? { source: repo.source, root: repo.status.root } : null,
  };
}

/** Whether `p` is the pull request of the branch checked out in `repo`. */
export function isCurrentPull(p: PullSummary, repo: Repo, gh: RepoOnGitHub): boolean {
  const s = repo.status;
  const prefix = `${gh.remote}/`;
  if (!s.branch || !s.upstream?.startsWith(prefix)) return false;
  return (
    p.headRef === s.upstream.slice(prefix.length) &&
    p.headOwner === gh.repo.owner &&
    p.headRepo === gh.repo.name
  );
}

/** What a pull request's icon and colour say. */
export type PullLook = 'open' | 'draft' | 'merged' | 'closed';

export function pullLook(p: Pick<PullSummary, 'state' | 'draft'>): PullLook {
  if (p.state === 'merged') return 'merged';
  if (p.state === 'closed') return 'closed';
  return p.draft ? 'draft' : 'open';
}

/** How the checks went, as one word for the UI (`null`: there are none). */
export function checksLook(state: CheckState | null): 'success' | 'failure' | 'pending' | null {
  if (state === 'success' || state === 'neutral' || state === 'skipped') return 'success';
  if (state === 'failure' || state === 'cancelled') return 'failure';
  if (state === 'pending') return 'pending';
  return null;
}

/** Seconds since 1970 of an ISO 8601 time. */
export function epochOf(iso: string): number {
  return Math.floor(Date.parse(iso) / 1000);
}

/**
 * The text of `path` at commit `rev`: from the local repository when it has the commit, else
 * from GitHub. `null` when it is not text.
 */
async function textAt(target: PullTarget, rev: string, path: string): Promise<string | null> {
  if (target.local) {
    try {
      const local = await commands.gitOriginalAt(target.local.source, target.local.root, rev, path);
      // The file is known to exist at `rev`: nothing here means the commit is not.
      if (local !== null) return local;
    } catch {
      // Not text here (or too large): GitHub says which.
    }
  }
  const remote = await commands.githubFile(target.repo, rev, path);
  if (!remote) throw new Error(t('github.pr.fileMissing', { path, commit: shortHash(rev) }));
  return remote.text;
}

/** Compares file `f` of a pull request as its branch left it with where the branch started. */
export async function openPullFile(
  near: string | undefined,
  target: PullTarget,
  files: PullFiles,
  f: PullFile,
): Promise<void> {
  const name = fileName(f.path);
  const language = languageFor(name);
  const before = f.previous ?? f.path;
  try {
    const [old, now] = await Promise.all([
      f.change === 'added' ? Promise.resolve('') : textAt(target, files.mergeBase, before),
      f.change === 'deleted' ? Promise.resolve('') : textAt(target, files.head, f.path),
    ]);
    if (old === null || now === null) {
      toast.info(t('github.pr.binaryFile', { name }), {
        action: {
          label: t('github.openOnGitHub'),
          onClick: () => void openUrl(pullFilesUrl(target)),
        },
      });
      return;
    }
    const number = String(target.number);
    showDiff(
      `diff:${pullDocId(target.repo, target.number)}\n${files.head}\n${f.path}`,
      t('github.pr.diffName', { name, number }),
      {
        kind: 'text',
        text: old,
        label: t('git.revisionName', {
          name: fileName(before),
          commit: shortHash(files.mergeBase),
        }),
        language,
      },
      newSnapshot(t('git.revisionName', { name, commit: shortHash(files.head) }), now, language),
      near,
    );
  } catch (e) {
    toast.error(errorMessage(e));
  }
}

/** The pull request's Files tab on GitHub. */
export function pullFilesUrl(target: PullTarget): string {
  return `${pullUrl(target.repo, target.number)}/files`;
}
