// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Publishing a local repository to GitHub: a new repository is created there (the Publish to
 * GitHub dialog, [`PublishHost`]), added as a remote, and the current branch is pushed to it.
 */
import { toast } from 'sonner';
import { create } from 'zustand';

import { commands } from '@/lib/ipc';
import i18n from '@/lib/i18n';

import { publishRepo } from '../git/remoteOps';
import { refreshAfterGit, type Repo } from '../git/status';

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, opts);

interface PublishRequest {
  repo: Repo;
  /** With the new remote's name once it is added; `null` when cancelled. */
  resolve: (remote: string | null) => void;
}

export const usePublish = create<{ req: PublishRequest | null }>()(() => ({ req: null }));

/**
 * Opens the Publish to GitHub dialog for `repo`: creates the repository and adds it as a
 * remote. Its name, `null` when cancelled.
 */
export function newGitHubRemote(repo: Repo): Promise<string | null> {
  return new Promise((resolve) => {
    usePublish.getState().req?.resolve(null);
    usePublish.setState({ req: { repo, resolve } });
  });
}

/** Creates a repository on GitHub for `repo` and pushes its current branch there. */
export async function publishToGitHub(repo: Repo): Promise<boolean> {
  const remote = await newGitHubRemote(repo);
  if (!remote) return false;
  if (!repo.status.branch || !repo.status.commit) {
    toast.success(t('github.publish.addedNoCommit', { remote }));
    return true;
  }
  return publishRepo(repo, false, remote);
}

/**
 * A repository name GitHub takes for the folder `folder`: what it would make of it itself
 * (runs of other characters become `-`).
 */
export function repoNameFor(folder: string): string {
  const name = folder
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/\.git$/i, '');
  return name === '.' || name === '..' ? '' : name.slice(0, 100);
}

/** Whether GitHub takes `name` for a repository (as the core checks it). */
export function validRepoName(name: string): boolean {
  return (
    /^[A-Za-z0-9._-]{1,100}$/.test(name) &&
    name !== '.' &&
    name !== '..' &&
    !name.toLowerCase().endsWith('.git')
  );
}

/** A name for the new remote: `origin` when it is free, else `github`, `github-2`… */
export function remoteNameFor(existing: readonly string[]): string {
  if (!existing.includes('origin')) return 'origin';
  if (!existing.includes('github')) return 'github';
  let n = 2;
  while (existing.includes(`github-${String(n)}`)) n += 1;
  return `github-${String(n)}`;
}

/** Adds `url` to `repo` as a new remote; its name. */
export async function addGitHubRemote(repo: Repo, url: string): Promise<string> {
  const existing = (await commands.gitRemotes(repo.source, repo.status.root)).map((r) => r.name);
  const name = remoteNameFor(existing);
  await commands.gitRemoteAdd(repo.source, repo.status.root, name, url);
  await refreshAfterGit(repo).catch(() => undefined);
  return name;
}
