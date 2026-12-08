// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Checking out a pull request in the repository it was opened from. Its commits are fetched
 * from the remote that is the pull request's repository, as `<remote>/pull/<n>` (GitHub keeps
 * every pull request there, from forks too; on servers this is plain git). A pull request from
 * a branch of that repository is checked out as that branch, tracking it, so pushing updates
 * the pull request; one from a fork as `pr/<n>`. Checked out again, the branch moves forward
 * to the pull request's latest commit when it has none of its own.
 */
import { toast } from 'sonner';

import { commands, errorMessage, type GitBranch, type GitHubRepo, type GitRemote } from '@/lib/ipc';
import i18n from '@/lib/i18n';
import { queryClient } from '@/lib/queries';

import { switchBranch } from '../git/BranchPicker';
import { runForValue } from '../git/ops';
import { fetchPull } from '../git/remoteOps';
import { refreshGit, remotesKey, repoFor, type Repo } from '../git/status';
import type { PullTarget } from '../store';
import { parseGitHubRemote } from './remote';

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, opts);

/** What a checkout needs to know of a pull request. */
export interface PullHead {
  number: number;
  state: 'open' | 'closed' | 'merged';
  headRef: string;
  headOwner: string | null;
  headRepo: string | null;
  crossRepository: boolean;
}

const same = (a: string | null | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();

/** Which remote of a repository is GitHub repository `gh`. */
export function remoteOf(remotes: readonly GitRemote[], gh: GitHubRepo): string | null {
  for (const r of remotes) {
    const at = r.url ? parseGitHubRemote(r.url, [gh.host]) : null;
    if (at && same(at.host, gh.host) && same(at.owner, gh.owner) && same(at.name, gh.name))
      return r.name;
  }
  return null;
}

/** How pull request `p` of `gh` is checked out from `remote`, given the local branches. */
export interface CheckoutPlan {
  /** Its branch, to fetch too: open and in the repository itself. */
  fetchHead: string | null;
  /** The local branch. */
  branch: string;
  /** What the branch starts at or moves forward to (a full ref name). */
  target: string;
  exists: boolean;
  /** A new branch tracks `target` (the pull request's branch). */
  track: boolean;
}

type LocalBranch = Pick<GitBranch, 'name' | 'remote' | 'upstream' | 'current'>;

/**
 * The branch pull request `p` of `gh` is (or would be) checked out as, from `remote`: a local
 * branch that follows its branch on `remote` (the current one first, then one of the same name),
 * else a new one of that name while the pull request is open and no other branch has the name,
 * else `pr/<n>`. A pull request from a fork is always `pr/<n>`, even when a local branch follows a
 * same-named branch of `remote`.
 */
export function checkoutPlan(
  p: PullHead,
  gh: GitHubRepo,
  remote: string,
  branches: readonly LocalBranch[],
): CheckoutPlan {
  const locals = branches.filter((b) => !b.remote);
  const local = (name: string) => locals.find((b) => b.name === name);
  const number = String(p.number);
  const pullRef = `refs/remotes/${remote}/pull/${number}`;
  const open = p.state === 'open';
  const own = !p.crossRepository && same(p.headOwner, gh.owner) && same(p.headRepo, gh.name);
  if (own) {
    const tracking = `${remote}/${p.headRef}`;
    const following = locals.filter((b) => b.upstream === tracking);
    const existing =
      following.find((b) => b.current) ??
      following.find((b) => b.name === p.headRef) ??
      following[0];
    // Once closed, its branch may be gone: the pull request's own ref has its commits.
    if (existing) {
      return {
        fetchHead: open ? p.headRef : null,
        branch: existing.name,
        target: open ? `refs/remotes/${tracking}` : pullRef,
        exists: true,
        track: true,
      };
    }
    // A branch of that name that is not this one stays as it is.
    if (open && !local(p.headRef)) {
      return {
        fetchHead: p.headRef,
        branch: p.headRef,
        target: `refs/remotes/${tracking}`,
        exists: false,
        track: true,
      };
    }
  }
  const branch = `pr/${number}`;
  return { fetchHead: null, branch, target: pullRef, exists: Boolean(local(branch)), track: false };
}

/**
 * Whether the current branch (`status`) is pull request `p` of `gh` checked out, the branch
 * [`checkoutPlan`] would pick. `remote` is the repository's remote that is `gh`, if it has one.
 */
export function isCheckedOut(
  status: { branch: string | null; upstream: string | null },
  p: PullHead,
  gh: GitHubRepo,
  remote: string | null,
): boolean {
  if (!status.branch) return false;
  if (status.branch === `pr/${String(p.number)}`) return true;
  if (remote === null) return false;
  const current = { name: status.branch, remote: false, upstream: status.upstream, current: true };
  const plan = checkoutPlan(p, gh, remote, [current]);
  return plan.exists && plan.branch === status.branch;
}

/** The repository a pull request tab was opened from, with its status read. */
export async function localRepo(target: PullTarget): Promise<Repo | null> {
  const at = target.local;
  if (!at) return null;
  const known = repoFor(at.source, at.root);
  if (known) return known;
  await refreshGit(at.source, at.root, { force: true });
  return repoFor(at.source, at.root);
}

async function remotes(repo: Repo): Promise<GitRemote[]> {
  return queryClient.query({
    queryKey: remotesKey(repo.key),
    queryFn: () => commands.gitRemotes(repo.source, repo.status.root),
    staleTime: 60_000,
  });
}

/** The remote of `repo` that is the pull request's repository, if it has one. */
export async function pullRemote(repo: Repo, gh: GitHubRepo): Promise<string | null> {
  return remoteOf(await remotes(repo), gh);
}

/** Checks pull request `p` of `target` out in the repository it was opened from. */
export async function checkoutPull(target: PullTarget, p: PullHead): Promise<boolean> {
  try {
    const repo = await localRepo(target);
    if (!repo) {
      toast.info(t('github.checkout.noRepo'));
      return false;
    }
    const remote = await pullRemote(repo, target.repo);
    if (!remote) {
      toast.error(
        t('github.checkout.noRemote', { repo: `${target.repo.owner}/${target.repo.name}` }),
      );
      return false;
    }
    const plan0 = checkoutPlan(p, target.repo, remote, []);
    if (!(await fetchPull(repo, remote, p.number, plan0.fetchHead))) return false;
    const { branches } = await commands.gitBranches(repo.source, repo.status.root);
    const plan = checkoutPlan(p, target.repo, remote, branches);
    const fresh = repoFor(repo.source, repo.status.root) ?? repo;
    if (fresh.status.branch !== plan.branch) {
      const switched = await switchBranch(
        fresh,
        plan.exists
          ? { branch: plan.branch, start: null, track: false }
          : { branch: plan.branch, start: plan.target, track: plan.track },
      );
      if (!switched) return false;
      if (!plan.exists) return true;
    }
    // Already there: up to the pull request's latest commit, if it has no commits of its own.
    const now = repoFor(repo.source, repo.status.root) ?? fresh;
    const ff = await runForValue(
      now,
      () => commands.gitFastForward(now.source, now.status.root, plan.target),
      { writes: true },
    );
    if (!ff) return false;
    if (ff.value === 'forwarded')
      toast.success(t('github.checkout.updated', { branch: plan.branch }));
    else if (ff.value === 'diverged')
      toast.info(t('github.checkout.diverged', { branch: plan.branch }), { duration: 10_000 });
    else if (fresh.status.branch === plan.branch)
      toast.success(t('github.checkout.upToDate', { branch: plan.branch }));
    return true;
  } catch (e) {
    toast.error(errorMessage(e));
    return false;
  }
}
