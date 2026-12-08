// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * What the commit graph does with a commit: compares a file it changed with the version before
 * it, starts a branch there, and copies its hash or subject.
 */
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { toast } from 'sonner';

import { askText } from '@/components/ask';
import i18n from '@/lib/i18n';
import { commands, errorMessage, type GitCommitDetail, type GitCommitFile } from '@/lib/ipc';

import { useExplorer } from '../../explorer/store';
import { newSnapshot } from '../documents';
import { showDiff } from '../diff';
import { fileName, languageFor } from '../fileTypes';
import { docKey } from '../store';
import { switchBranch } from './BranchPicker';
import { branchNameProblem } from './branches';
import { setRowOpen } from './ChangeTree';
import { shortHash } from './format';
import { joinRepoPath, type Repo } from './status';

const t = i18n.t.bind(i18n);

/** The key of the Graph group of `repo` in the tree (whether it is open). */
export function graphRowKey(repo: Repo): string {
  return `${repo.key}\ngraph`;
}

/** Shows the commit graph of `repo`: the source control view, with its Graph group open. */
export function showGraph(repo: Repo): void {
  setRowOpen(graphRowKey(repo), true);
  useExplorer.getState().show('git', true);
}

/**
 * Compares file `f` as commit `c` left it (right) with its version in the commit's first parent
 * (left; empty for a new file, or in a first commit), beside pane `near`. Both read-only.
 */
export async function openCommitFile(
  near: string | undefined,
  repo: Repo,
  c: GitCommitDetail,
  f: GitCommitFile,
): Promise<void> {
  const root = repo.status.root;
  const ref = { source: repo.source, path: joinRepoPath(root, f.path) };
  const name = fileName(f.path);
  const parent = c.parents[0];
  const commit = shortHash(c.commit);
  const language = languageFor(name);
  try {
    const [before, after] = await Promise.all([
      parent === undefined || f.change === 'added'
        ? Promise.resolve(null)
        : commands.gitOriginalAt(repo.source, root, parent, f.origPath ?? f.path),
      f.change === 'deleted'
        ? Promise.resolve(null)
        : commands.gitOriginalAt(repo.source, root, c.commit, f.path),
    ]);
    showDiff(
      `diff:git-commit:${c.commit}\n${docKey(ref)}`,
      t('git.graph.diffName', { name, commit }),
      {
        kind: 'text',
        text: before ?? '',
        label: parent
          ? t('git.revisionName', {
              name: fileName(f.origPath ?? f.path),
              commit: shortHash(parent),
            })
          : t('git.graph.noParent', { name }),
        language,
      },
      newSnapshot(t('git.revisionName', { name, commit }), after ?? '', language),
      near,
    );
  } catch (e) {
    toast.error(errorMessage(e));
  }
}

/**
 * Asks for a name and creates a branch at `commit` (a full hash) of `repo`, then switches to it
 * (offering to stash local changes in the way).
 */
export async function branchAtCommit(repo: Repo, commit: string): Promise<boolean> {
  let branches;
  try {
    branches = (await commands.gitBranches(repo.source, repo.status.root)).branches;
  } catch (e) {
    toast.error(errorMessage(e));
    return false;
  }
  const name = await askText({
    title: t('git.graph.branchTitle', { commit: shortHash(commit) }),
    description: t('git.graph.branchBody'),
    label: t('git.branchName'),
    confirm: t('git.createBranchButton'),
    validate: (text) => {
      const problem = branchNameProblem(text.trim(), branches);
      return problem ? t(`git.${problem}`) : null;
    },
  });
  const branch = name?.trim();
  if (!branch) return false;
  return switchBranch(repo, { branch, start: commit, track: false });
}

/** Copies `text` and says so with `done`. */
export function copyWithToast(text: string, done: string): void {
  void writeText(text).then(
    () => toast.success(done),
    (e: unknown) => toast.error(errorMessage(e)),
  );
}
