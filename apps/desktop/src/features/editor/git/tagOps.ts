// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Tags from the source control view, the branch picker and the command palette: creating one
 * (lightweight, or annotated with a message) at HEAD or a branch, deleting one, and what a new
 * tag's name may be. Pushing tags is in `remoteOps`.
 */
import { toast } from 'sonner';
import { create } from 'zustand';

import { askConfirm } from '@/components/ask';
import i18n from '@/lib/i18n';
import { commands, type FsSource, type GitTag } from '@/lib/ipc';

import { refNameInvalid } from './branches';
import { runInRepo } from './ops';
import { pushTags } from './remoteOps';
import { repoFor, type Repo } from './status';

const t = i18n.t.bind(i18n);

/** Why `name` cannot name a new tag (an i18n key under `git.tags.`), or `null` when it can. */
export function tagNameProblem(name: string, existing: GitTag[]): string | null {
  if (name === '') return 'nameEmpty';
  if (refNameInvalid(name)) return 'nameInvalid';
  if (existing.some((x) => x.name === name)) return 'nameTaken';
  return null;
}

/** What a new tag points at: `rev` (`HEAD`, a branch's full name or a commit), named `label`. */
export interface TagTarget {
  rev: string;
  label: string;
}

/** The Create Tag dialog, while it is open. */
export const useTagDialog = create<{
  open: { source: FsSource; root: string; target: TagTarget } | null;
}>()(() => ({ open: null }));

/** Opens the Create Tag dialog of `repo`, for `target` (default: `HEAD`). */
export function openCreateTag(repo: Repo, target?: TagTarget): void {
  const head = repo.status.branch ?? repo.status.commit ?? 'HEAD';
  useTagDialog.setState({
    open: {
      source: repo.source,
      root: repo.status.root,
      target: target ?? { rev: 'HEAD', label: head },
    },
  });
}

/**
 * Creates tag `name` at `target` in the repository at `root` of `source`: annotated with
 * `message`, else lightweight. Offers to push it. `true` when it was created.
 */
export async function createTag(
  source: FsSource,
  root: string,
  name: string,
  target: TagTarget,
  message: string,
): Promise<boolean> {
  const repo = repoFor(source, root);
  if (!repo) return false;
  const done = await runInRepo(repo, () =>
    commands.gitTagCreate(source, root, name, target.rev, message.trim()),
  );
  if (!done) return false;
  toast.success(t('git.tags.created', { tag: name, at: target.label }), {
    action: {
      label: t('git.tags.push'),
      onClick: () => {
        const now = repoFor(source, root);
        if (now) void pushTags(now, name);
      },
    },
  });
  return true;
}

/** Deletes tag `tag` of `repo` (here, not on its remotes), after asking. */
export async function deleteTag(repo: Repo, tag: GitTag): Promise<boolean> {
  const ok = await askConfirm({
    title: t('git.tags.deleteTitle', { tag: tag.name }),
    description: t('git.tags.deleteBody'),
    confirm: t('common.delete'),
    danger: true,
  });
  if (!ok) return false;
  const done = await runInRepo(repo, () =>
    commands.gitTagDelete(repo.source, repo.status.root, tag.name),
  );
  if (done) toast.success(t('git.tags.deleted', { tag: tag.name }));
  return done;
}
