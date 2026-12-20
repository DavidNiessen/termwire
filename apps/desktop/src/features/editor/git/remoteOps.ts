// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Talking to remotes: fetch, pull, push, publish and sync, from the Changes view, the command
 * palette and (fetch) in the background. One action runs per repository at a time, shared with
 * the other git actions; its progress shows in the Changes view, where it can be stopped.
 * Questions from git and ssh (passwords, passphrases, host keys) come up in the app's prompt
 * dialog; background fetches never ask.
 */
import { Channel } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { create } from 'zustand';

import { askChoice, askConfirm, askText } from '@/components/ask';
import {
  commands,
  errorMessage,
  isCmdError,
  type GitBranch,
  type GitTag,
  type GitNetEvent,
  type GitPullMode,
  type GitPullResult,
  type GitPushResult,
} from '@/lib/ipc';
import i18n from '@/lib/i18n';

import { autoSaveDocs, checkOnDisk } from '../documents';
import { currentEditorSettings } from '../settings';
// The GitHub side builds on this module, which offers it after a push: the modules import each
// other, which is fine as neither uses the other while it loads. (They were imported
// dynamically, which saved nothing: the git panel and the palette import them anyway.)
import { createPullOffer } from '../github/newPull';
import { newGitHubRemote } from '../github/publish';
import { docsOf, setBusy, useGitBusy } from './ops';
import { refreshAfterGit, repoFor, useGit, type Repo } from './status';

const t = i18n.t.bind(i18n);

export type NetAction = 'fetch' | 'pull' | 'push' | 'publish' | 'sync' | 'delete';

/** A network action that is running in a repository. */
export interface NetRun {
  op: string;
  action: NetAction;
  /** git's phase (`Receiving objects`) and how far it is. */
  phase: string | null;
  percent: number | null;
  /** What ssh says while it waits (touch your security key). */
  notice: string | null;
}

/** Running network actions, by repository key. */
export const useGitNet = create<{ runs: Record<string, NetRun> }>()(() => ({ runs: {} }));

function update(key: string, patch: Partial<NetRun> | null): void {
  useGitNet.setState((s) => {
    if (patch === null)
      return { runs: Object.fromEntries(Object.entries(s.runs).filter(([k]) => k !== key)) };
    const cur = s.runs[key];
    return cur ? { runs: { ...s.runs, [key]: { ...cur, ...patch } } } : s;
  });
}

/** How often repositories are fetched in the background (milliseconds). */
export const AUTO_FETCH_EVERY = 3 * 60_000;

/** How a network action ended; `null`: it did not run (another action runs there). */
type Outcome<T> = { value: T } | { error: unknown } | { stopped: true } | null;

/** Starts one git call of an action: gets the operation's id and progress channel. */
type Start<T> = (op: string, events: Channel<GitNetEvent>) => Promise<T>;

/**
 * Runs network action `action` in `repo` unless an action runs there. `call` runs its git
 * calls through the function it gets (each is an operation of its own, so a sync stops in
 * its pull or its push). With `writes` (a pull), open files are saved first and follow the
 * disk after.
 */
async function withOp<T>(
  repo: Repo,
  action: NetAction,
  call: (run: <U>(start: Start<U>) => Promise<U>) => Promise<T>,
  opts: { writes?: boolean } = {},
): Promise<Outcome<T>> {
  const key = repo.key;
  if (useGitBusy.getState().busy[key]) return null;
  setBusy(key, true);
  useGitNet.setState((s) => ({
    runs: { ...s.runs, [key]: { op: '', action, phase: null, percent: null, notice: null } },
  }));
  const run = <U>(start: Start<U>): Promise<U> => {
    const op = crypto.randomUUID();
    const events = new Channel<GitNetEvent>();
    events.onmessage = (e) => {
      if (e.type === 'progress') update(key, { phase: e.phase, percent: e.percent ?? null });
      else update(key, { notice: e.text ?? null });
    };
    update(key, { op, phase: null, percent: null, notice: null });
    return start(op, events);
  };
  try {
    if (opts.writes) await autoSaveDocs(docsOf(repo, ['']));
    return { value: await call(run) };
  } catch (e) {
    if (isCmdError(e) && e.code === 'cancelled') return { stopped: true };
    return { error: e };
  } finally {
    update(key, null);
    await refreshAfterGit(repo);
    setBusy(key, false);
    if (opts.writes) await checkOnDisk(docsOf(repo, ['']));
  }
}

/** Whether `o` succeeded; says why when it did not (and was not refused before it started). */
function settled<T>(o: Outcome<T>, action: NetAction): o is { value: T } {
  if (o === null) return false;
  if ('value' in o) return true;
  if ('stopped' in o) toast(t('git.stopped', { action: t(`git.net.${action}`) }));
  else toast.error(errorMessage(o.error));
  return false;
}

/** Stops the network action running in `repo`. */
export function stopNet(repo: Repo): void {
  const op = useGitNet.getState().runs[repo.key]?.op;
  if (op) void commands.gitStop(op);
}

/** The remote of the current branch's upstream (`origin` of `origin/main`), if it has one. */
function upstreamRemote(repo: Repo): string | null {
  const up = repo.status.upstream;
  if (!up) return null;
  const slash = up.indexOf('/');
  return slash > 0 ? up.slice(0, slash) : null;
}

/**
 * Fetches pull request `number` from `remote` (`<remote>/pull/<number>`), and its branch `head`
 * when it is in the remote's repository (`<remote>/<head>`).
 */
export async function fetchPull(
  repo: Repo,
  remote: string,
  number: number,
  head: string | null,
): Promise<boolean> {
  const o = await withOp(repo, 'fetch', (run) =>
    run((op, events) =>
      commands.gitFetchPull(repo.source, repo.status.root, remote, number, head, op, events),
    ),
  );
  return settled(o, 'fetch');
}

/** Fetches every remote of the repository (`all`) or the current branch's remote. */
export async function fetchRepo(repo: Repo, all = false): Promise<boolean> {
  const remote = all ? null : upstreamRemote(repo);
  const o = await withOp(repo, 'fetch', (run) =>
    run((op, events) => commands.gitFetch(repo.source, repo.status.root, remote, true, op, events)),
  );
  if (!settled(o, 'fetch')) return false;
  toast.success(t('git.fetched'));
  return true;
}

/**
 * The refresh button: fetches the current branch's remote (every remote without an upstream),
 * then reads everything again. Only a failure is told; when another action runs there, it
 * reads again without fetching.
 */
export async function refreshRepo(repo: Repo): Promise<void> {
  const o = await withOp(repo, 'fetch', (run) =>
    run((op, events) =>
      commands.gitFetch(repo.source, repo.status.root, upstreamRemote(repo), true, op, events),
    ),
  );
  if (o === null) await refreshAfterGit(repo);
  else settled(o, 'fetch');
}

/** Last background fetch per repository key. */
const lastAutoFetch = new Map<string, number>();

/**
 * Fetches the repository `dir` is in, in the background, when the setting is on, it has an
 * upstream and it was not fetched for [`AUTO_FETCH_EVERY`]: never asks, says nothing (a
 * failure waits for the next time).
 */
export function autoFetch(source: Repo['source'], dir: string): void {
  if (!currentEditorSettings().autoFetch) return;
  const repo = repoFor(source, dir);
  if (!repo?.status.upstream) return;
  const now = Date.now();
  if (now - (lastAutoFetch.get(repo.key) ?? 0) < AUTO_FETCH_EVERY) return;
  lastAutoFetch.set(repo.key, now);
  void withOp(repo, 'fetch', (run) =>
    run((op, events) =>
      commands.gitFetch(repo.source, repo.status.root, upstreamRemote(repo), false, op, events),
    ),
  );
}

/** What a pull says when it is done. */
function pulledToast(r: GitPullResult): void {
  if (r.conflicts.length > 0) {
    const shown = r.conflicts.slice(0, 5).join(', ');
    toast.warning(t('git.pullConflicts', { count: r.conflicts.length }), {
      description: `${shown}${r.conflicts.length > 5 ? ' …' : ''}. ${t(
        r.rebased ? 'git.resolveRebase' : 'git.resolveMerge',
      )}`,
      duration: 30_000,
    });
  } else if (r.stashKept) {
    toast.warning(t('git.pulledStashKept'), { duration: 30_000 });
  } else {
    toast.success(t(r.updated ? 'git.pulled' : 'git.upToDate'));
  }
}

/**
 * Pulls the current branch's upstream (`mode`: as configured, merge or rebase); `true` when
 * it did. When local changes are in the way, asks to stash them for the pull and put them
 * back.
 */
export async function pullRepo(repo: Repo, mode: GitPullMode = 'default'): Promise<boolean> {
  if (!repo.status.branch) {
    toast.error(t('git.detachedNoPull'));
    return false;
  }
  if (!repo.status.upstream) return offerPublish(repo);
  const pull = (autostash: boolean) =>
    withOp(
      repo,
      'pull',
      (run) =>
        run((op, events) =>
          commands.gitPull(repo.source, repo.status.root, mode, autostash, op, events),
        ),
      { writes: true },
    );
  let o = await pull(false);
  if (o && 'error' in o && isCmdError(o.error) && o.error.code === 'conflict') {
    const ok = await askConfirm({
      title: t('git.pullBlockedTitle'),
      description: t('git.pullBlockedBody'),
      confirm: t('git.stashAndPull'),
    });
    if (!ok) return false;
    o = await pull(true);
  }
  if (!settled(o, 'pull')) return false;
  pulledToast(o.value);
  return o.value.conflicts.length === 0;
}

/** What a push says when the remote refused it; `true` when it went through. */
function pushedToast(
  repo: Repo,
  r: GitPushResult,
  done: string,
  action?: { label: string; onClick: () => void },
): boolean {
  if (r.rejected === 'behind') {
    toast.error(t('git.pushBehind'), {
      duration: 20_000,
      action: { label: t('git.pull'), onClick: () => void pullRepo(repo) },
    });
    return false;
  }
  if (r.rejected === 'stale') {
    toast.error(t('git.pushStale'), {
      duration: 20_000,
      action: { label: t('git.fetch'), onClick: () => void fetchRepo(repo) },
    });
    return false;
  }
  toast.success(done, action ? { action, duration: 10_000 } : {});
  return true;
}

/** Opening a pull request from the branch just published, when the repository is on GitHub. */
function pullOffer(repo: Repo): { label: string; onClick: () => void } | undefined {
  return createPullOffer(repo) ?? undefined;
}

/** Pushes the current branch to its upstream (publishes it when it has none). */
export async function pushRepo(repo: Repo, force = false): Promise<boolean> {
  if (!repo.status.branch) {
    toast.error(t('git.detachedNoPush'));
    return false;
  }
  if (!repo.status.upstream) return offerPublish(repo);
  if (force) {
    const ok = await askConfirm({
      title: t('git.forcePushTitle', { branch: repo.status.branch }),
      description: t('git.forcePushBody', { upstream: repo.status.upstream }),
      confirm: t('git.forcePush'),
      danger: true,
    });
    if (!ok) return false;
  }
  const upstream = repo.status.upstream;
  const o = await withOp(repo, 'push', (run) =>
    run((op, events) => commands.gitPush(repo.source, repo.status.root, force, op, events)),
  );
  return settled(o, 'push') && pushedToast(repo, o.value, t('git.pushed', { upstream }));
}

/** Offers to publish a branch that has no upstream. */
async function offerPublish(repo: Repo): Promise<boolean> {
  const ok = await askConfirm({
    title: t('git.noUpstreamTitle', { branch: repo.status.branch ?? '' }),
    description: t('git.noUpstreamBody'),
    confirm: t('git.publish'),
  });
  return ok ? publishRepo(repo) : false;
}

/**
 * Publishes the current branch: pushes it to a remote (the only one, the one picked, or one
 * added first) and makes it the branch's upstream.
 */
/** Deletes the branch remote-tracking branch `b` follows on its remote, after asking. */
export async function deleteRemoteBranch(repo: Repo, b: GitBranch): Promise<boolean> {
  const ok = await askConfirm({
    title: t('git.ops.deleteRemoteTitle', { branch: b.name }),
    description: t('git.ops.deleteRemoteBody'),
    confirm: t('common.delete'),
    danger: true,
  });
  if (!ok) return false;
  const o = await withOp(repo, 'delete', (run) =>
    run((op, events) =>
      commands.gitRemoteBranchDelete(repo.source, repo.status.root, b.refname, op, events),
    ),
  );
  if (!settled(o, 'delete')) return false;
  if (o.value.rejected) {
    toast.error(t('git.ops.deleteRemoteRefused', { branch: b.name }));
    return false;
  }
  toast.success(t('git.ops.deletedRemote', { branch: b.name }));
  return true;
}

/**
 * Pushes tag `tag` (a name) of `repo`, every tag when `null`, to a remote: the only one, or the
 * one picked.
 */
export async function pushTags(repo: Repo, tag: string | null): Promise<boolean> {
  let remote: string | null;
  try {
    remote = await pickRemote(repo, tag ? t('git.tags.pushTo', { tag }) : t('git.tags.pushAllTo'));
  } catch (e) {
    toast.error(errorMessage(e));
    return false;
  }
  if (!remote) return false;
  const to = remote;
  const o = await withOp(repo, 'push', (run) =>
    run((op, events) => commands.gitTagPush(repo.source, repo.status.root, to, tag, op, events)),
  );
  if (!settled(o, 'push')) return false;
  toast.success(
    tag ? t('git.tags.pushed', { tag, remote: to }) : t('git.tags.pushedAll', { remote: to }),
  );
  return true;
}

/** Deletes tag `tag` of `repo` on a remote (the only one, or the one picked), after asking. */
export async function deleteRemoteTag(repo: Repo, tag: GitTag): Promise<boolean> {
  let remote: string | null;
  try {
    remote = await pickRemote(repo, t('git.tags.deleteRemoteFrom', { tag: tag.name }));
  } catch (e) {
    toast.error(errorMessage(e));
    return false;
  }
  if (!remote) return false;
  const from = remote;
  const ok = await askConfirm({
    title: t('git.tags.deleteRemoteTitle', { tag: tag.name, remote: from }),
    description: t('git.tags.deleteRemoteBody'),
    confirm: t('common.delete'),
    danger: true,
  });
  if (!ok) return false;
  const o = await withOp(repo, 'delete', (run) =>
    run((op, events) =>
      commands.gitTagDeleteRemote(repo.source, repo.status.root, from, tag.name, op, events),
    ),
  );
  if (!settled(o, 'delete')) return false;
  toast.success(t('git.tags.deletedRemote', { tag: tag.name, remote: from }));
  return true;
}

export async function publishRepo(
  repo: Repo,
  offerPull = true,
  /** The remote to publish to; asked when not given. */
  into?: string,
): Promise<boolean> {
  const branch = repo.status.branch;
  if (!branch) {
    toast.error(t('git.detachedNoPush'));
    return false;
  }
  let remote: string | null;
  try {
    remote = into ?? (await pickRemote(repo, t('git.publishTo', { branch })));
  } catch (e) {
    toast.error(errorMessage(e));
    return false;
  }
  if (!remote) return false;
  const to = remote;
  const o = await withOp(repo, 'publish', (run) =>
    run((op, events) => commands.gitPublish(repo.source, repo.status.root, to, op, events)),
  );
  if (!settled(o, 'publish')) return false;
  const offer = offerPull && !o.value.rejected ? pullOffer(repo) : undefined;
  return pushedToast(repo, o.value, t('git.published', { branch, remote: to }), offer);
}

/**
 * A remote of `repo`: the only one, the one picked, or a new one (a new repository on GitHub,
 * or another remote); `null`: cancelled.
 */
async function pickRemote(repo: Repo, title: string): Promise<string | null> {
  const remotes = await commands.gitRemotes(repo.source, repo.status.root);
  if (remotes.length === 0) {
    const where = await askChoice({
      title: t('git.publishWhereTitle'),
      description: t('git.publishWhereBody'),
      choices: [
        { value: 'other', label: t('git.otherRemote'), variant: 'secondary' },
        { value: 'github', label: t('git.newOnGitHub'), variant: 'primary' },
      ],
    });
    if (where === 'other') return addRemote(repo);
    if (where !== 'github') return null;
    return newGitHubRemote(repo);
  }
  const only = remotes[0];
  if (remotes.length === 1 && only) return only.name;
  const shown = remotes.slice(0, 4);
  return askChoice({
    title,
    description: t('git.pickRemoteBody'),
    choices: shown.map((r) => ({
      value: r.name,
      label: r.name,
      variant: r.name === 'origin' ? ('primary' as const) : ('secondary' as const),
    })),
  });
}

/** Asks for a remote's URL and name and adds it; its name, `null` when cancelled. */
export async function addRemote(repo: Repo): Promise<string | null> {
  const url = await askText({
    title: t('git.addRemoteTitle'),
    description: t('git.addRemoteBody'),
    label: t('git.remoteUrl'),
    placeholder: 'git@github.com:you/project.git',
    confirm: t('common.next'),
  });
  if (!url) return null;
  let existing: string[] = [];
  try {
    existing = (await commands.gitRemotes(repo.source, repo.status.root)).map((r) => r.name);
  } catch {
    // Named as the user says; the core checks again.
  }
  const name = await askText({
    title: t('git.addRemoteTitle'),
    label: t('git.remoteName'),
    initial: existing.includes('origin') ? '' : 'origin',
    confirm: t('git.addRemote'),
  });
  if (!name) return null;
  try {
    await commands.gitRemoteAdd(repo.source, repo.status.root, name.trim(), url.trim());
    toast.success(t('git.remoteAdded', { name: name.trim() }));
    return name.trim();
  } catch (e) {
    toast.error(errorMessage(e));
    return null;
  }
}

/** Asks which remote to remove, confirms and removes it. */
export async function removeRemote(repo: Repo): Promise<boolean> {
  try {
    const remotes = await commands.gitRemotes(repo.source, repo.status.root);
    if (remotes.length === 0) {
      toast(t('git.noRemotes'));
      return false;
    }
    const only = remotes[0];
    const name =
      remotes.length === 1 && only
        ? only.name
        : await askChoice({
            title: t('git.removeRemoteTitle'),
            choices: remotes.slice(0, 4).map((r) => ({
              value: r.name,
              label: r.name,
              variant: 'secondary' as const,
            })),
          });
    if (!name) return false;
    const url = remotes.find((r) => r.name === name)?.url ?? '';
    const ok = await askConfirm({
      title: t('git.removeRemoteConfirm', { name }),
      description: t('git.removeRemoteBody', { url }),
      confirm: t('common.remove'),
      danger: true,
    });
    if (!ok) return false;
    await commands.gitRemoteRemove(repo.source, repo.status.root, name);
    toast.success(t('git.remoteRemoved', { name }));
    return true;
  } catch (e) {
    toast.error(errorMessage(e));
    return false;
  } finally {
    await refreshAfterGit(repo);
  }
}

/**
 * Syncs the current branch with its upstream, like VS Code's Sync Changes: pulls (as
 * configured), then pushes the branch's own commits.
 */
export async function syncRepo(repo: Repo): Promise<boolean> {
  if (!repo.status.upstream) return publishRepo(repo);
  const pulled = await pullRepo(repo);
  if (!pulled) return false;
  const now = useGit.getState().repos[repo.key] ?? repo;
  if (!now.status.ahead) return true;
  if (now.status.files.some((f) => f.staged === 'conflicted' || f.unstaged === 'conflicted'))
    return false;
  return pushRepo(now);
}
