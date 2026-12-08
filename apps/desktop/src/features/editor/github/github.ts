// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * GitHub for the repositories open in Termwire: which GitHub repository a repository's remote
 * is, whether the GitHub CLI is there and logged in, and opening (or copying links to) the
 * repository, a branch, a file at lines, a folder or a commit on GitHub.
 *
 * Opening pages needs no GitHub CLI: the remote says where the repository is. The CLI is only
 * asked which other hosts it knows (GitHub Enterprise servers), and only for remotes that are
 * not on github.com.
 */
import { useQuery } from '@tanstack/react-query';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { openUrl } from '@tauri-apps/plugin-opener';
import { toast } from 'sonner';

import { commands, errorMessage, type GitHubStatus, type GitRemote } from '@/lib/ipc';
import i18n from '@/lib/i18n';
import { queryClient } from '@/lib/queries';
import type { FileRef } from '@/stores/app';

import { normPath, remotesKey, repoFor, type Repo } from '../git/status';
import {
  blobUrl,
  commitUrl,
  linkRef,
  parseGitHubRemote,
  pickGitHubRemote,
  repoUrl,
  selectedLines,
  treeUrl,
  type GitHubRepoRef,
  type LineSpan,
} from './remote';

export const GITHUB_STATUS_KEY = ['githubStatus'];

/** Whether the GitHub CLI is installed and who it is logged in as (asked once in a while). */
export function githubStatus(): Promise<GitHubStatus> {
  return queryClient.query({
    queryKey: GITHUB_STATUS_KEY,
    queryFn: () => commands.githubStatus(),
    staleTime: 5 * 60_000,
  });
}

export function useGitHubStatus(enabled = true) {
  return useQuery({
    queryKey: GITHUB_STATUS_KEY,
    queryFn: () => commands.githubStatus(),
    staleTime: 5 * 60_000,
    enabled,
  });
}

/** A repository's GitHub side: the remote, and the GitHub repository it is. */
export interface RepoOnGitHub {
  remote: string;
  repo: GitHubRepoRef;
}

/** Under the remotes' key: a change of the remotes (refreshAfterGit) asks again. */
const githubKey = (repo: Repo) => [...remotesKey(repo.key), 'github', repo.status.upstream];

function remotesOf(repo: Repo): Promise<GitRemote[]> {
  return queryClient.query({
    queryKey: remotesKey(repo.key),
    queryFn: () => commands.gitRemotes(repo.source, repo.status.root),
    staleTime: 60_000,
  });
}

async function findGitHub(repo: Repo): Promise<RepoOnGitHub | null> {
  const remotes = await remotesOf(repo);
  const found = pickGitHubRemote(remotes, repo.status.upstream);
  // A remote on a host that is not obviously GitHub may be an Enterprise server the CLI knows.
  const unknown = remotes.some((r) => r.url && !parseGitHubRemote(r.url));
  if (found && !unknown) return found;
  if (!unknown) return null;
  const hosts = await githubStatus().then(
    (s) => s.accounts.map((a) => a.host),
    () => [],
  );
  return pickGitHubRemote(remotes, repo.status.upstream, hosts);
}

/** `repo`'s GitHub repository; `null` when no remote is on GitHub. */
export function githubOf(repo: Repo): Promise<RepoOnGitHub | null> {
  return queryClient.query({
    queryKey: githubKey(repo),
    queryFn: () => findGitHub(repo),
    staleTime: 60_000,
  });
}

export function useGitHubOf(repo: Repo | null): RepoOnGitHub | null {
  return useGitHubOfKnown(repo) ?? null;
}

/** [`useGitHubOf`], `undefined` until it is known (`null`: no remote is on GitHub). */
export function useGitHubOfKnown(repo: Repo | null): RepoOnGitHub | null | undefined {
  const q = useQuery({
    queryKey: repo ? githubKey(repo) : ['githubNone'],
    queryFn: () => (repo ? findGitHub(repo) : null),
    staleTime: 60_000,
    enabled: Boolean(repo),
  });
  return q.data;
}

/** What is known of `repo`'s GitHub repository without asking (for menus built on the spot). */
export function cachedGitHubOf(repo: Repo): RepoOnGitHub | null {
  const known = queryClient.getQueryData<RepoOnGitHub | null>(githubKey(repo));
  if (known === undefined) void githubOf(repo).catch(() => null);
  return known ?? null;
}

export { selectedLines };

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, opts);

/** `repo`'s GitHub repository, or `null` after saying why there is none. */
async function resolve(repo: Repo): Promise<RepoOnGitHub | null> {
  try {
    const gh = await githubOf(repo);
    if (!gh) toast.info(t('github.notOnGitHub'));
    return gh;
  } catch (e) {
    toast.error(errorMessage(e));
    return null;
  }
}

async function open(url: string): Promise<void> {
  try {
    await openUrl(url);
  } catch (e) {
    toast.error(errorMessage(e));
  }
}

async function copy(url: string): Promise<void> {
  try {
    await writeText(url);
    toast.success(t('github.linkCopied'));
  } catch (e) {
    toast.error(errorMessage(e));
  }
}

export async function openRepoOnGitHub(repo: Repo): Promise<void> {
  const gh = await resolve(repo);
  if (gh) await open(repoUrl(gh.repo));
}

/** Opens the current branch on GitHub (as it is there: the upstream it tracks). */
export async function openBranchOnGitHub(repo: Repo): Promise<void> {
  const gh = await resolve(repo);
  if (!gh) return;
  const s = repo.status;
  const prefix = `${gh.remote}/`;
  if (!s.branch || !s.upstream?.startsWith(prefix)) {
    toast.info(t('github.branchNotPushed', { branch: s.branch ?? s.commit ?? 'HEAD' }));
    return;
  }
  await open(treeUrl(gh.repo, s.upstream.slice(prefix.length)));
}

export async function openCommitOnGitHub(repo: Repo, commit: string): Promise<void> {
  const gh = await resolve(repo);
  if (gh) await open(commitUrl(gh.repo, commit));
}

/** File (or folder, with `dir`) `ref` on GitHub, at `lines`; copied as a link with `copy`. */
export async function openPathOnGitHub(
  ref: FileRef,
  opts: { lines?: LineSpan; dir?: boolean; copy?: boolean } = {},
): Promise<void> {
  const repo = repoFor(ref.source, ref.path);
  if (!repo) {
    toast.info(t('github.notInRepo'));
    return;
  }
  const gh = await resolve(repo);
  if (!gh) return;
  const root = normPath(repo.status.root);
  const path = normPath(ref.path);
  const rel = path === root ? '' : path.slice(root.length + 1);
  const at = linkRef(repo.status, gh.remote);
  const rev = (opts.copy ? at.permalink : at.branch) ?? 'HEAD';
  const url =
    opts.dir || rel === '' ? treeUrl(gh.repo, rev, rel) : blobUrl(gh.repo, rev, rel, opts.lines);
  await (opts.copy ? copy(url) : open(url));
}
