// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Forking a repository on GitHub from a local clone of it (the Fork dialog, [`ForkHost`]): the
 * fork is made for the account or one of its organizations, then added to the local
 * repository, either as `origin` with the original renamed `upstream` (as `gh repo fork` does)
 * or as a remote beside it.
 */
import { toast } from 'sonner';
import { create } from 'zustand';

import { commands, type GitRemote } from '@/lib/ipc';
import i18n from '@/lib/i18n';

import { refreshAfterGit, type Repo } from '../git/status';
import type { RepoOnGitHub } from './github';

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, opts);

interface ForkRequest {
  repo: Repo;
  on: RepoOnGitHub;
}

export const useFork = create<{ req: ForkRequest | null }>()(() => ({ req: null }));

/** Opens the Fork dialog for `repo`, whose remote `on.remote` is `on.repo` on GitHub. */
export function forkOnGitHub(repo: Repo, on: RepoOnGitHub): void {
  useFork.setState({ req: { repo, on } });
}

/** How the fork joins the local repository's remotes. */
export type ForkRemotes = 'swap' | 'beside';

/** What happens to the remotes: what is renamed (if anything) and the fork's remote name. */
export interface ForkPlan {
  rename: { from: string; to: string } | null;
  add: string;
}

/** A name not in `taken`: `base`, else `base-2`, `base-3`… */
function freeName(base: string, taken: readonly string[]): string {
  if (!taken.includes(base)) return base;
  let n = 2;
  while (taken.includes(`${base}-${String(n)}`)) n += 1;
  return `${base}-${String(n)}`;
}

/**
 * The remotes after forking the repository of remote `from` for `owner`. `swap`: the fork takes
 * `from`'s name and `from` becomes `upstream` (`null` when `upstream` is taken by another
 * remote). `beside`: the fork is added as `owner` (or a free name like it).
 */
export function forkPlan(
  remotes: readonly string[],
  from: string,
  owner: string,
  how: ForkRemotes,
): ForkPlan | null {
  if (how === 'swap') {
    if (remotes.includes('upstream')) return null;
    return { rename: { from, to: 'upstream' }, add: from };
  }
  const base = /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(owner) ? owner : 'fork';
  return { rename: null, add: freeName(base, remotes) };
}

/** Carries out `plan` in `repo`, the fork at `url`; says how it went. */
export async function applyForkPlan(
  repo: Repo,
  plan: ForkPlan,
  url: string,
  fork: string,
): Promise<void> {
  const { source } = repo;
  const root = repo.status.root;
  try {
    if (plan.rename) await commands.gitRemoteRename(source, root, plan.rename.from, plan.rename.to);
    try {
      await commands.gitRemoteAdd(source, root, plan.add, url);
    } catch (e) {
      // Not added: the original keeps its name.
      if (plan.rename)
        await commands
          .gitRemoteRename(source, root, plan.rename.to, plan.rename.from)
          .catch(() => undefined);
      throw e;
    }
  } finally {
    await refreshAfterGit(repo).catch(() => undefined);
  }
  toast.success(
    plan.rename
      ? t('github.fork.doneSwap', { fork, remote: plan.add, upstream: plan.rename.to })
      : t('github.fork.doneBeside', { fork, remote: plan.add }),
  );
}

/** The names of `remotes`. */
export const remoteNames = (remotes: readonly GitRemote[]) => remotes.map((r) => r.name);
