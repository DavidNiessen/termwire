// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Acting on a pull request through the GitHub CLI: commenting, reviewing, asking for reviews,
 * merging, updating its branch, closing or reopening it, and marking it ready for review or a
 * draft. Each says how it went and reads the pull request (and the lists) again.
 */
import { toast } from 'sonner';

import { askConfirm } from '@/components/ask';
import {
  commands,
  errorMessage,
  type MergeMethod,
  type PullDetail,
  type ReviewEvent,
} from '@/lib/ipc';
import i18n from '@/lib/i18n';

import { refreshGit } from '../git/status';
import type { PullTarget } from '../store';
import { refreshPulls } from './pulls';

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, opts);

/** Runs `work`, then says `done` (or why it failed) and reads the pull requests again. */
async function act(
  target: PullTarget,
  work: () => Promise<unknown>,
  done: string,
): Promise<boolean> {
  try {
    await work();
    toast.success(done);
    return true;
  } catch (e) {
    toast.error(errorMessage(e));
    return false;
  } finally {
    await refreshPulls(target.repo);
  }
}

export function commentOn(target: PullTarget, body: string): Promise<boolean> {
  return act(
    target,
    () => commands.githubComment(target.repo, target.number, body),
    t('github.act.commented'),
  );
}

/** Reviews the pull request as of the head commit `d` shows. */
export function reviewPull(
  target: PullTarget,
  d: PullDetail,
  event: ReviewEvent,
  body: string,
): Promise<boolean> {
  return act(
    target,
    () => commands.githubReview(target.repo, target.number, event, body, d.headOid),
    t(`github.act.reviewed.${event}`),
  );
}

/** Closes the pull request (after `comment`, when there is one), or reopens it. */
export async function setPullOpen(
  target: PullTarget,
  open: boolean,
  comment = '',
): Promise<boolean> {
  return act(
    target,
    async () => {
      if (comment.trim()) await commands.githubComment(target.repo, target.number, comment);
      await commands.githubSetPullOpen(target.repo, target.number, open);
    },
    open ? t('github.act.reopened') : t('github.act.closed'),
  );
}

export function setDraft(target: PullTarget, d: PullDetail, draft: boolean): Promise<boolean> {
  return act(
    target,
    () => commands.githubSetDraft(target.repo.host, d.nodeId, draft),
    draft ? t('github.act.drafted') : t('github.act.ready'),
  );
}

/** Merges the base branch into the pull request's branch, on GitHub. */
export function updateBranch(target: PullTarget, d: PullDetail): Promise<boolean> {
  return act(
    target,
    () => commands.githubUpdateBranch(target.repo, target.number, d.headOid),
    t('github.act.updated', { base: d.pull.baseRef }),
  );
}

export function requestReviewers(
  target: PullTarget,
  add: string[],
  remove: string[],
): Promise<boolean> {
  return act(
    target,
    () => commands.githubRequestReviewers(target.repo, target.number, add, remove),
    t('github.act.reviewersSaved'),
  );
}

/** Whether the pull request's branch is still there and the user may delete it. */
export function canDeleteBranch(d: PullDetail): boolean {
  return !d.pull.crossRepository && d.viewerCanPush && d.headRefExists;
}

/** Deletes the branch of a merged or closed pull request on GitHub. */
export async function deleteBranch(target: PullTarget, d: PullDetail): Promise<boolean> {
  const ok = await act(
    target,
    () => commands.githubDeleteBranch(target.repo, d.pull.headRef),
    t('github.act.branchDeleted', { branch: d.pull.headRef }),
  );
  if (ok && target.local) await refreshGit(target.local.source, target.local.root, { force: true });
  return ok;
}

/** What GitHub names a merge commit or squashed commit when nothing else is said. */
export function mergeDefaults(
  d: PullDetail,
  method: MergeMethod,
): { title: string; message: string } {
  const p = d.pull;
  const number = String(p.number);
  if (method === 'squash') {
    const message = d.commitCount > 1 ? d.commits.map((c) => `* ${c.headline}`).join('\n') : '';
    return { title: `${p.title} (#${number})`, message };
  }
  const from = p.headOwner ? `${p.headOwner}/${p.headRef}` : p.headRef;
  return { title: `Merge pull request #${number} from ${from}`, message: p.title };
}

/**
 * Merges the pull request as shown in `d` with `method` (`title` and `message` for the commit;
 * empty for GitHub's defaults), then deletes its branch with `deleteBranch`. Asks first when
 * GitHub says requirements are not met.
 */
export async function mergePull(
  target: PullTarget,
  d: PullDetail,
  method: MergeMethod,
  title: string,
  message: string,
  deleteBranch: boolean,
): Promise<boolean> {
  if (d.mergeState === 'blocked') {
    const ok = await askConfirm({
      title: t('github.merge.blockedTitle'),
      description: t('github.merge.blockedBody'),
      confirm: t('github.merge.anyway'),
      danger: true,
    });
    if (!ok) return false;
  }
  try {
    await commands.githubMerge(target.repo, target.number, {
      method,
      head: d.headOid,
      title: title.trim() || null,
      message: message.trim() ? message : null,
    });
  } catch (e) {
    toast.error(errorMessage(e));
    await refreshPulls(target.repo);
    return false;
  }
  let deleted = false;
  if (deleteBranch && canDeleteBranch(d)) {
    try {
      await commands.githubDeleteBranch(target.repo, d.pull.headRef);
      deleted = true;
    } catch (e) {
      toast.error(
        t('github.merge.deleteFailed', { branch: d.pull.headRef, error: errorMessage(e) }),
      );
    }
  }
  toast.success(
    deleted
      ? t('github.merge.mergedDeleted', {
          number: d.pull.number,
          base: d.pull.baseRef,
          branch: d.pull.headRef,
        })
      : t('github.merge.merged', { number: d.pull.number, base: d.pull.baseRef }),
  );
  await refreshPulls(target.repo);
  // The local repository's view of its remote branches is behind now.
  if (target.local) await refreshGit(target.local.source, target.local.root, { force: true });
  return true;
}
