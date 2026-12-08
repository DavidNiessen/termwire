// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Working with branches from the branch picker, the Changes view and the command palette:
 * merging a branch into the current one, rebasing the current one onto a branch, the merge or
 * rebase in progress (continue, skip, abort), and renaming and deleting branches. Each runs as
 * the other git actions do (one per repository, open files saved first and following the disk
 * after); local changes in the way can be stashed for the merge or rebase.
 */
import { toast } from 'sonner';

import { askChoice, askConfirm, askText } from '@/components/ask';
import {
  commands,
  isCmdError,
  type GitBranch,
  type GitMergeResult,
  type GitOperationStep,
} from '@/lib/ipc';
import i18n from '@/lib/i18n';
import { useExplorer } from '../../explorer/store';

import { branchNameProblem } from './branches';
import { runForValue, runInRepo } from './ops';
import type { Repo } from './status';

const t = i18n.t.bind(i18n);

/** Says how a merge, rebase or continue ended (`done`: what to say when it went through). */
function settled(r: GitMergeResult, done: string): void {
  if (r.conflicts.length > 0) {
    toast.warning(t('git.ops.conflicts', { count: r.conflicts.length }), {
      description: r.conflicts.slice(0, 5).join('\n'),
      duration: 15_000,
      action: {
        label: t('git.ops.showChanges'),
        onClick: () => useExplorer.getState().show('git', true),
      },
    });
  } else if (r.stopped) {
    toast.info(t('git.ops.stoppedToEdit'));
  } else if (!r.updated) {
    toast(t('git.upToDate'));
  } else {
    toast.success(done);
  }
}

/**
 * Runs merge or rebase `start` (with `autostash`) in `repo`; when local changes are in the way,
 * offers to stash them and runs it again with them stashed. The result, or `null`.
 */
async function withStash(
  repo: Repo,
  start: (autostash: boolean) => Promise<GitMergeResult>,
  title: string,
): Promise<GitMergeResult | null> {
  const first = await runForValue(
    repo,
    async (): Promise<GitMergeResult | 'blocked'> => {
      try {
        return await start(false);
      } catch (e) {
        if (isCmdError(e) && e.code === 'conflict') return 'blocked';
        throw e;
      }
    },
    { writes: true },
  );
  if (!first) return null;
  if (first.value !== 'blocked') return first.value;
  const choice = await askChoice({
    title,
    description: t('git.ops.blockedBody'),
    choices: [{ value: 'stash', label: t('git.ops.stashAnd') }],
  });
  if (choice !== 'stash') return null;
  const again = await runForValue(repo, () => start(true), { writes: true });
  return again?.value ?? null;
}

/** Merges branch `b` into the current branch of `repo`. */
export async function mergeBranch(repo: Repo, b: GitBranch): Promise<boolean> {
  const into = repo.status.branch;
  if (!into) {
    toast.error(t('git.ops.detached'));
    return false;
  }
  const r = await withStash(
    repo,
    (autostash) => commands.gitMerge(repo.source, repo.status.root, b.refname, autostash),
    t('git.ops.mergeBlocked', { branch: b.name, into }),
  );
  if (!r) return false;
  settled(r, t('git.ops.merged', { branch: b.name, into }));
  return r.conflicts.length === 0;
}

/** Rebases the current branch of `repo` onto branch `b`. */
export async function rebaseOnto(repo: Repo, b: GitBranch): Promise<boolean> {
  const branch = repo.status.branch;
  if (!branch) {
    toast.error(t('git.ops.detached'));
    return false;
  }
  const r = await withStash(
    repo,
    (autostash) => commands.gitRebase(repo.source, repo.status.root, b.refname, autostash),
    t('git.ops.rebaseBlocked', { branch, onto: b.name }),
  );
  if (!r) return false;
  settled(r, t('git.ops.rebased', { branch, onto: b.name }));
  return r.conflicts.length === 0;
}

/** Continues, skips or aborts the operation in progress in `repo` (aborting asks first). */
export async function operationStep(repo: Repo, step: GitOperationStep): Promise<boolean> {
  const op = repo.status.operation;
  if (!op) return false;
  const what = t(`git.ops.kind.${op.kind}`);
  if (step === 'abort') {
    const ok = await askConfirm({
      title: t('git.ops.abortTitle', { what }),
      description: t('git.ops.abortBody'),
      confirm: t('git.ops.abort'),
      danger: true,
    });
    if (!ok) return false;
  }
  const ran = await runForValue(
    repo,
    () => commands.gitOperationStep(repo.source, repo.status.root, step),
    { writes: true },
  );
  if (!ran) return false;
  if (step === 'abort') {
    toast.success(t('git.ops.aborted', { what }));
    return true;
  }
  settled(ran.value, t('git.ops.finished', { what }));
  return true;
}

/** Asks for a new name for local branch `b` of `repo` and renames it. */
export async function renameBranch(
  repo: Repo,
  b: GitBranch,
  branches: GitBranch[],
): Promise<boolean> {
  // Keeping its own name is not a clash.
  const others = branches.filter((x) => x.refname !== b.refname);
  const name = await askText({
    title: t('git.ops.renameTitle', { branch: b.name }),
    label: t('git.branchName'),
    initial: b.name,
    confirm: t('git.ops.rename'),
    validate: (text) => {
      const problem = branchNameProblem(text.trim(), others);
      return problem ? t(`git.${problem}`) : null;
    },
  });
  const to = name?.trim();
  if (!to || to === b.name) return false;
  const done = await runInRepo(repo, () =>
    commands.gitBranchRename(repo.source, repo.status.root, b.name, to),
  );
  if (done) toast.success(t('git.ops.renamed', { from: b.name, to }));
  return done;
}

/**
 * Deletes local branch `b` of `repo` after asking; one with commits that are not merged only
 * after asking again.
 */
export async function deleteBranch(repo: Repo, b: GitBranch): Promise<boolean> {
  const ok = await askConfirm({
    title: t('git.ops.deleteTitle', { branch: b.name }),
    description: t('git.ops.deleteBody'),
    confirm: t('common.delete'),
    danger: true,
  });
  if (!ok) return false;
  const ran = await runForValue(repo, async () => {
    try {
      await commands.gitBranchDelete(repo.source, repo.status.root, b.name, false);
      return 'deleted' as const;
    } catch (e) {
      if (isCmdError(e) && e.code === 'conflict') return 'unmerged' as const;
      throw e;
    }
  });
  if (!ran) return false;
  if (ran.value === 'unmerged') {
    const force = await askConfirm({
      title: t('git.ops.unmergedTitle', { branch: b.name }),
      description: t('git.ops.unmergedBody'),
      confirm: t('git.ops.deleteAnyway'),
      danger: true,
    });
    if (!force) return false;
    const done = await runInRepo(repo, () =>
      commands.gitBranchDelete(repo.source, repo.status.root, b.name, true),
    );
    if (!done) return false;
  }
  toast.success(t('git.ops.deleted', { branch: b.name }));
  return true;
}
