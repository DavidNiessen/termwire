// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The stash from the source control view and the command palette: stashing the local changes
 * (with a message, untracked files too if asked), applying, popping and dropping a stash, and
 * comparing a stashed file with the version it was changed from.
 */
import { toast } from 'sonner';

import { askConfirm, askText } from '@/components/ask';
import i18n from '@/lib/i18n';
import { commands, errorMessage, type GitStash, type GitStashFile } from '@/lib/ipc';

import { useExplorer } from '../../explorer/store';
import { newSnapshot } from '../documents';
import { showDiff } from '../diff';
import { fileName, languageFor } from '../fileTypes';
import { docKey } from '../store';
import { shortHash } from './format';
import { runForValue, runInRepo } from './ops';
import { joinRepoPath, type Repo } from './status';

const t = i18n.t.bind(i18n);

/** How a stash is named to the user: `stash@{2}`. */
export function stashName(s: GitStash): string {
  return `stash@{${String(s.index)}}`;
}

/** What a stash is about: its message, or for one git named, the commit it was made on. */
export function stashTitle(s: GitStash): string {
  return s.wip ? t('git.stash.wip', { commit: s.message }) : s.message;
}

/**
 * Asks for a message and stashes the local changes of `repo` (with `untracked`, untracked
 * files too). `true` when something was stashed.
 */
export async function stashChanges(repo: Repo, untracked: boolean): Promise<boolean> {
  const files = repo.status.files.filter((f) => untracked || f.unstaged !== 'untracked');
  if (files.length === 0) {
    toast(t(untracked ? 'git.stash.nothing' : 'git.stash.nothingTracked'));
    return false;
  }
  const message = await askText({
    title: t(untracked ? 'git.stash.titleUntracked' : 'git.stash.title'),
    description: t('git.stash.body'),
    label: t('git.stash.message'),
    placeholder: t('git.stash.placeholder'),
    confirm: t('git.stash.stash'),
    allowEmpty: true,
  });
  if (message === null) return false;
  const made = await runForValue(
    repo,
    () => commands.gitStashPush(repo.source, repo.status.root, message.trim(), untracked),
    { writes: true },
  );
  if (!made) return false;
  if (made.value === null) {
    toast(t('git.stash.nothing'));
    return false;
  }
  toast.success(t('git.stash.stashed'));
  return true;
}

/**
 * Applies stash `s` of `repo`, and with `pop` drops it afterwards (git keeps it when it had
 * conflicts). `true` when it applied, also with conflicts.
 */
export async function applyStash(repo: Repo, s: GitStash, pop: boolean): Promise<boolean> {
  const ran = await runForValue(
    repo,
    () => commands.gitStashApply(repo.source, repo.status.root, s.index, s.commit, pop),
    { writes: true },
  );
  if (!ran) return false;
  const r = ran.value;
  const name = stashName(s);
  if (r.conflicts.length > 0) {
    toast.warning(t('git.ops.conflicts', { count: r.conflicts.length }), {
      description: pop ? t('git.stash.keptOnConflict', { name }) : r.conflicts.join('\n'),
      duration: 15_000,
      action: {
        label: t('git.ops.showChanges'),
        onClick: () => useExplorer.getState().show('git', true),
      },
    });
  } else {
    toast.success(t(r.dropped ? 'git.stash.popped' : 'git.stash.applied', { name }));
  }
  return true;
}

/** Pops the newest stash of `repo`. */
export async function popLatestStash(repo: Repo): Promise<boolean> {
  try {
    const list = await commands.gitStashes(repo.source, repo.status.root);
    const newest = list.stashes[0];
    if (!newest) {
      toast(t('git.stash.none'));
      return false;
    }
    return await applyStash(repo, newest, true);
  } catch (e) {
    toast.error(errorMessage(e));
    return false;
  }
}

/** Drops stash `s` of `repo`, after asking. */
export async function dropStash(repo: Repo, s: GitStash): Promise<boolean> {
  const name = stashName(s);
  const ok = await askConfirm({
    title: t('git.stash.dropTitle', { name }),
    description: t('git.stash.dropBody', { message: stashTitle(s) }),
    confirm: t('git.stash.drop'),
    danger: true,
  });
  if (!ok) return false;
  const done = await runInRepo(repo, () =>
    commands.gitStashDrop(repo.source, repo.status.root, s.index, s.commit),
  );
  if (done) toast.success(t('git.stash.dropped', { name }));
  return done;
}

/** Drops all `stashes` of `repo` (newest first, as listed), after asking. */
export async function clearStashes(repo: Repo, stashes: GitStash[]): Promise<boolean> {
  const newest = stashes[0];
  if (!newest) return false;
  const ok = await askConfirm({
    title: t('git.stash.clearTitle', { count: stashes.length }),
    description: t('git.stash.clearBody'),
    confirm: t('git.stash.clear'),
    danger: true,
  });
  if (!ok) return false;
  const done = await runInRepo(repo, () =>
    commands.gitStashClear(repo.source, repo.status.root, newest.commit),
  );
  if (done) toast.success(t('git.stash.cleared'));
  return done;
}

/**
 * Compares file `f` of stash `s` as it was stashed (right) with the version it was changed
 * from (left, the commit the stash was made on; empty for a new or untracked file), beside pane
 * `near`. Both sides are read-only.
 */
export async function openStashFile(
  near: string | undefined,
  repo: Repo,
  s: GitStash,
  where: { base: string; untracked: string | null },
  f: GitStashFile,
): Promise<void> {
  const root = repo.status.root;
  const ref = { source: repo.source, path: joinRepoPath(root, f.path) };
  const name = fileName(f.path);
  const stash = stashName(s);
  const language = languageFor(name);
  try {
    const [before, after] = await Promise.all([
      f.untracked || f.change === 'added'
        ? Promise.resolve(null)
        : commands.gitOriginalAt(repo.source, root, where.base, f.path),
      f.change === 'deleted'
        ? Promise.resolve(null)
        : commands.gitOriginalAt(
            repo.source,
            root,
            f.untracked && where.untracked ? where.untracked : s.commit,
            f.path,
          ),
    ]);
    showDiff(
      `diff:git-stash:${s.commit}\n${docKey(ref)}`,
      t('git.stash.diffName', { name, stash }),
      {
        kind: 'text',
        text: before ?? '',
        label: t('git.revisionName', { name, commit: shortHash(where.base) }),
        language,
      },
      newSnapshot(t('git.stash.fileName', { name, stash }), after ?? '', language),
      near,
    );
  } catch (e) {
    toast.error(errorMessage(e));
  }
}
