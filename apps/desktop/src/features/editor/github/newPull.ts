// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Opening a pull request from the current branch of a local repository, in a tab: into which
 * repository (the one it was forked from, or itself) and branch, with what title and
 * description. What the branch brings is compared locally (`git_compare`) against the base
 * branch as the repository last fetched it. Creating it first puts the branch on GitHub
 * (publishes or pushes it), then opens the pull request through the GitHub CLI.
 */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';

import {
  commands,
  errorMessage,
  type FileChange,
  type GitChange,
  type GitCommit,
  type GitCompare,
  type GitCompareFile,
  type GitHubRepo,
  type GitRemote,
  type PullFile,
} from '@/lib/ipc';
import i18n from '@/lib/i18n';
import { queryClient } from '@/lib/queries';

import { newSnapshot } from '../documents';
import { showDiff } from '../diff';
import { fileName, languageFor } from '../fileTypes';
import { shortHash } from '../git/format';
import { publishRepo, pushRepo } from '../git/remoteOps';
import { refreshGit, remotesKey, repoFor, type Repo } from '../git/status';
import { openDoc } from '../open';
import { addDoc, sourceKey, useEditor, type NewPullTarget } from '../store';
import { cachedGitHubOf } from './github';
import { openPull, pullsKey, refreshPulls } from './pulls';
import { parseGitHubRemote } from './remote';

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, opts);

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Whether `a` and `b` are the same GitHub repository. */
export function sameRepo(a: GitHubRepo, b: GitHubRepo): boolean {
  return same(a.host, b.host) && same(a.owner, b.owner) && same(a.name, b.name);
}

/** The document id of the tab that opens a pull request from repository `at`. */
export function newPullDocId(at: NewPullTarget): string {
  return `newpull:${sourceKey(at.source)}\n${at.root}`;
}

/** The tab that opens a pull request from the current branch of `repo` (beside pane `near`). */
export function openNewPull(near: string | undefined, repo: Repo): void {
  const target: NewPullTarget = { source: repo.source, root: repo.status.root };
  const id = newPullDocId(target);
  if (!useEditor.getState().docs[id]) {
    addDoc({
      id,
      ref: null,
      name: t('github.create.tabName'),
      viewer: 'newPull',
      diff: null,
      merge: null,
      pull: null,
      newPull: target,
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
  }
  openDoc(id, null, near ? { near } : {});
}

/** A toast action that opens a pull request from `repo`'s branch, when it is on GitHub. */
export function createPullOffer(repo: Repo): { label: string; onClick: () => void } | null {
  if (!repo.status.branch || !cachedGitHubOf(repo)) return null;
  return { label: t('github.create.button'), onClick: () => openNewPull(undefined, repo) };
}

// --- What GitHub knows --------------------------------------------------------------------------

const infoKey = (repo: GitHubRepo) => ['githubRepoInfo', repo.host, repo.owner, repo.name];

/** What `repo` is on GitHub: its default branch, parent, templates, whether one can push. */
export function useRepoInfo(repo: GitHubRepo | null) {
  return useQuery({
    queryKey: repo ? infoKey(repo) : ['githubRepoInfo', 'none'],
    queryFn: () =>
      repo ? commands.githubRepoInfo(repo) : Promise.reject(new Error('no repository')),
    enabled: Boolean(repo),
    staleTime: 5 * 60_000,
    retry: false,
  });
}

/** The branches of `repo` whose names contain `text`, those with the latest commits first. */
export function useBaseBranches(repo: GitHubRepo | null, text: string) {
  return useQuery({
    queryKey: repo ? [...infoKey(repo), 'branches', text] : ['githubBranches', 'none'],
    queryFn: () =>
      repo ? commands.githubBranches(repo, text) : Promise.reject(new Error('no repository')),
    enabled: Boolean(repo),
    staleTime: 60_000,
    retry: false,
    placeholderData: keepPreviousData,
  });
}

/** The open pull request of `branch` of `owner`'s repository into `base`, if there is one. */
export function useOpenPullOf(
  base: GitHubRepo | null,
  owner: string | null,
  branch: string | null,
) {
  return useQuery({
    queryKey:
      base && owner && branch ? [...pullsKey(base), 'of', owner, branch] : ['githubPullOf', 'none'],
    queryFn: () =>
      base && owner && branch
        ? commands.githubOpenPullOf(base, owner, branch)
        : Promise.reject(new Error('no branch')),
    enabled: Boolean(base && owner && branch),
    staleTime: 30_000,
    retry: false,
  });
}

// --- The branch ---------------------------------------------------------------------------------

/** The remote of upstream `upstream` (`origin` of `origin/feature/x`), and its branch there. */
export function upstreamParts(
  upstream: string | null,
  remotes: readonly Pick<GitRemote, 'name'>[],
): { remote: string; branch: string } | null {
  if (!upstream) return null;
  // The longest remote name that fits: remote names may have slashes too.
  const remote = remotes
    .map((r) => r.name)
    .filter((name) => upstream.startsWith(`${name}/`))
    .sort((a, b) => b.length - a.length)[0];
  return remote ? { remote, branch: upstream.slice(remote.length + 1) } : null;
}

/** The GitHub repository remote `name` is, on `host`. */
export function remoteRepo(
  remotes: readonly GitRemote[],
  name: string,
  host: string,
): GitHubRepo | null {
  const url = remotes.find((r) => r.name === name)?.url;
  const at = url ? parseGitHubRemote(url, [host]) : null;
  return at && same(at.host, host) ? at : null;
}

/**
 * Where the branch of `repo` stands with GitHub: `unpublished` (no upstream), `ahead` (commits
 * to push), `diverged` (both have commits the other does not: pull first), else `pushed` (also
 * when GitHub has more: the pull request takes those).
 */
export type HeadState = 'unpublished' | 'ahead' | 'diverged' | 'pushed';

export function headState(repo: Pick<Repo, 'status'>): HeadState {
  const s = repo.status;
  if (!s.upstream) return 'unpublished';
  if ((s.ahead ?? 0) === 0) return 'pushed';
  return (s.behind ?? 0) > 0 ? 'diverged' : 'ahead';
}

/** What branch `head` of `repo` brings into `base` (a full ref name), compared locally. */
export function useCompare(repo: Repo | null, base: string | null) {
  return useQuery({
    queryKey:
      repo && base
        ? [...remotesKey(repo.key), 'compare', base, repo.status.commit ?? '']
        : ['gitCompare', 'none'],
    queryFn: () =>
      repo && base
        ? commands.gitCompare(repo.source, repo.status.root, base, 'HEAD')
        : Promise.reject(new Error('nothing to compare')),
    enabled: Boolean(repo && base && repo.status.commit),
    staleTime: 10_000,
    retry: false,
    placeholderData: keepPreviousData,
  });
}

// --- Title and description ----------------------------------------------------------------------

/**
 * The title GitHub suggests: the subject of the only commit, else the branch name in words
 * (`fix/footer-links` → `Fix/footer links`).
 */
export function defaultTitle(
  branch: string,
  commits: readonly Pick<GitCommit, 'subject'>[],
): string {
  const only = commits.length === 1 ? commits[0]?.subject.trim() : '';
  if (only) return only;
  const words = branch.replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The message of a commit without its subject line: the description GitHub suggests for one. */
export function messageBody(message: string): string {
  const lines = message.replace(/\r\n/g, '\n').split('\n');
  return lines.slice(1).join('\n').trim();
}

// --- Changed files ------------------------------------------------------------------------------

const CHANGE: Record<GitChange, FileChange> = {
  added: 'added',
  modified: 'modified',
  deleted: 'deleted',
  renamed: 'renamed',
  copied: 'copied',
  typeChanged: 'changed',
  untracked: 'added',
  conflicted: 'modified',
};

/** A locally compared file as the pull request lists show files. */
export function asPullFile(f: GitCompareFile): PullFile {
  return {
    path: f.path,
    previous: f.origPath,
    change: CHANGE[f.change],
    additions: f.additions ?? 0,
    deletions: f.deletions ?? 0,
  };
}

/** Compares file `f` as the branch has it with where the branch left the base branch. */
export async function openCompareFile(
  near: string | undefined,
  at: NewPullTarget,
  c: GitCompare,
  f: PullFile,
  base: string,
): Promise<void> {
  const since = c.mergeBase;
  if (!since) return;
  const name = fileName(f.path);
  const language = languageFor(name);
  const before = f.previous ?? f.path;
  const read = (rev: string, path: string) => commands.gitOriginalAt(at.source, at.root, rev, path);
  try {
    const [old, now] = await Promise.all([
      f.change === 'added' ? Promise.resolve('') : read(since, before),
      f.change === 'deleted' ? Promise.resolve('') : read(c.head, f.path),
    ]);
    if (old === null || now === null) {
      toast.info(t('github.pr.binaryFile', { name }));
      return;
    }
    showDiff(
      `diff:${newPullDocId(at)}\n${c.head}\n${f.path}`,
      t('github.create.diffName', { name, base }),
      {
        kind: 'text',
        text: old,
        label: t('git.revisionName', { name: fileName(before), commit: shortHash(since) }),
        language,
      },
      newSnapshot(t('git.revisionName', { name, commit: shortHash(c.head) }), now, language),
      near,
    );
  } catch (e) {
    toast.error(errorMessage(e));
  }
}

// --- Creating -----------------------------------------------------------------------------------

/** A pull request to open from the current branch. */
export interface PullDraft {
  /** The repository it goes into, and its branch. */
  repo: GitHubRepo;
  base: string;
  title: string;
  body: string;
  draft: boolean;
}

/**
 * Opens pull request `draft` from the current branch of the repository at `at`: publishes or
 * pushes the branch first, then creates the pull request and shows it in a tab beside `near`.
 * The number of the pull request, or `null` when it was not opened (the reason was shown).
 */
export async function createPull(
  near: string | undefined,
  at: NewPullTarget,
  draft: PullDraft,
): Promise<number | null> {
  try {
    await refreshGit(at.source, at.root, { force: true });
    let repo = repoFor(at.source, at.root);
    if (!repo?.status.branch) {
      toast.error(t('git.detachedNoPush'));
      return null;
    }
    const state = headState(repo);
    if (state === 'diverged') {
      toast.error(t('github.create.diverged', { branch: repo.status.branch }));
      return null;
    }
    if (state === 'unpublished' && !(await publishRepo(repo, false))) return null;
    if (state === 'ahead' && !(await pushRepo(repo))) return null;
    if (state !== 'pushed') {
      await refreshGit(at.source, at.root, { force: true });
      repo = repoFor(at.source, at.root) ?? repo;
    }

    const remotes = await queryClient.query({
      queryKey: remotesKey(repo.key),
      queryFn: () => commands.gitRemotes(at.source, at.root),
      staleTime: 0,
    });
    const up = upstreamParts(repo.status.upstream, remotes);
    const head = up ? remoteRepo(remotes, up.remote, draft.repo.host) : null;
    if (!up || !head) {
      toast.error(
        t('github.create.headNotOnGitHub', {
          remote: up?.remote ?? repo.status.upstream ?? '',
          host: draft.repo.host,
        }),
      );
      return null;
    }

    const existing = await commands.githubOpenPullOf(draft.repo, head.owner, up.branch);
    if (existing) {
      toast.info(t('github.create.exists', { number: existing.number }));
      openPull(near, { repo: draft.repo, number: existing.number, local: at }, existing.title);
      return existing.number;
    }
    const made = await commands.githubCreatePull(draft.repo, {
      base: draft.base,
      head: up.branch,
      headOwner: sameRepo(head, draft.repo) ? null : head.owner,
      title: draft.title,
      body: draft.body,
      draft: draft.draft,
    });
    void refreshPulls(draft.repo);
    toast.success(t('github.create.created', { number: made.number }));
    openPull(near, { repo: draft.repo, number: made.number, local: at }, made.title);
    return made.number;
  } catch (e) {
    toast.error(errorMessage(e));
    return null;
  }
}
