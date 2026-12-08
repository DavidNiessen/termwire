// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Opening a change from the Changes view: a comparison of the file's staged version with the
 * file (unstaged changes), of the committed version with the staged one (staged changes), the
 * file itself (untracked), its last version, read-only (deleted), or its merge (conflicted). A changed file compared with
 * its version in the last commit. And a version from a file's history compared with the file as
 * it is now.
 */
import { toast } from 'sonner';

import { commands, errorMessage, type GitFile, type GitLogEntry } from '@/lib/ipc';
import i18n from '@/lib/i18n';
import type { FileRef } from '@/stores/app';

import { parentDir } from '../../sftp/paths';
import { ensureDoc, newSnapshot } from '../documents';
import { showDiff } from '../diff';
import { fileName, languageFor } from '../fileTypes';
import { openDoc, openInEditor } from '../open';
import { docKey, useEditor } from '../store';
import { shortHash } from './format';
import { openMerge } from './mergeSession';
import { fileStatus, joinRepoPath, refreshGit, repoFor, type Repo } from './status';

/** Opens the change of `f` (its staged part with `staged`) beside (or in) pane `near`. */
export async function openChange(
  near: string | undefined,
  repo: Repo,
  f: GitFile,
  staged: boolean,
): Promise<void> {
  const path = joinRepoPath(repo.status.root, f.path);
  const ref = { source: repo.source, path };
  const name = fileName(path);
  const change = staged ? f.staged : f.unstaged;
  const t = (k: string) => i18n.t(k, { name });
  try {
    if (!staged && change === 'conflicted') {
      openMerge(near, repo, f);
      return;
    }
    if (!staged && change === 'untracked') {
      if (!f.path.endsWith('/')) openInEditor({ ...ref, ...(near ? { near } : {}) });
      return;
    }
    if (!staged && change === 'deleted') {
      const text = await commands.gitOriginal(ref.source, path, 'index');
      const id = newSnapshot(t('git.deletedName'), text ?? '', languageFor(name));
      openDoc(id, null, near ? { near } : {});
      return;
    }
    const language = languageFor(name);
    if (staged) {
      const [head, index] = await Promise.all([
        commands.gitOriginal(ref.source, path, 'head'),
        change === 'deleted'
          ? Promise.resolve('')
          : commands.gitOriginal(ref.source, path, 'index'),
      ]);
      const right = newSnapshot(t('git.indexName'), index ?? '', language);
      showDiff(
        `diff:git-staged\n${docKey(ref)}`,
        t('git.stagedDiffName'),
        { kind: 'text', text: head ?? '', label: t('git.headName'), language },
        right,
        near,
      );
      return;
    }
    const index = await commands.gitOriginal(ref.source, path, 'index');
    showDiff(
      `diff:git\n${docKey(ref)}`,
      t('git.diffName'),
      { kind: 'text', text: index ?? '', label: t('git.indexName'), language },
      ensureDoc(ref, 'text'),
      near,
    );
  } catch (e) {
    toast.error(errorMessage(e));
  }
}

/**
 * Whether file `f` has a version in the last commit to compare with: it is changed (staged or
 * not) and neither untracked, newly added nor deleted from the working tree.
 */
export function comparableWithHead(f: GitFile | null): boolean {
  if (!f || f.path.endsWith('/')) return false;
  if (f.unstaged === 'untracked' || f.unstaged === 'deleted' || f.staged === 'added') return false;
  return Boolean(f.staged ?? f.unstaged);
}

/**
 * Compares file `ref` as it is now (right, editable, with unsaved changes) with its version in
 * the last commit (left), all its changes at once, staged or not. A renamed file is compared
 * with its version under its old name. The repository's status is read first when it is not
 * known yet.
 */
export async function compareWithHead(ref: FileRef, near?: string): Promise<void> {
  const name = fileName(ref.path);
  try {
    let repo = repoFor(ref.source, ref.path);
    if (!repo) {
      await refreshGit(ref.source, parentDir(ref.path) ?? ref.path);
      repo = repoFor(ref.source, ref.path);
    }
    if (!repo) {
      toast.error(i18n.t('git.historyNoRepo'));
      return;
    }
    const f = fileStatus(repo, ref.path);
    const old = f?.origPath ? joinRepoPath(repo.status.root, f.origPath) : ref.path;
    const head = await commands.gitOriginal(ref.source, old, 'head');
    if (head === null) {
      toast.info(i18n.t('git.notInHead', { name }));
      return;
    }
    const language = languageFor(name);
    showDiff(
      `diff:git-head\n${docKey(ref)}`,
      i18n.t('git.headDiffName', { name }),
      {
        kind: 'text',
        text: head,
        label: i18n.t('git.headName', { name: fileName(old) }),
        language,
      },
      ensureDoc(ref, 'text'),
      near,
    );
  } catch (e) {
    toast.error(errorMessage(e));
  }
}

/** Opens the file of a change (not for deleted files). */
export function openChangedFile(near: string | undefined, repo: Repo, f: GitFile): void {
  const path = joinRepoPath(repo.status.root, f.path);
  openInEditor({ source: repo.source, path, ...(near ? { near } : {}) });
}

/** Compares file `ref` as it is now (right, editable) with its version in commit `entry`. */
export async function openRevision(
  near: string,
  repo: Repo,
  ref: FileRef,
  entry: GitLogEntry,
): Promise<void> {
  const name = fileName(ref.path);
  const commit = shortHash(entry.commit);
  try {
    const text = await commands.gitOriginalAt(
      ref.source,
      repo.status.root,
      entry.commit,
      entry.path,
    );
    const language = languageFor(name);
    showDiff(
      `diff:git-rev:${entry.commit}\n${docKey(ref)}`,
      i18n.t('git.revisionDiffName', { name, commit }),
      {
        kind: 'text',
        text: text ?? '',
        label: i18n.t('git.revisionName', { name, commit }),
        language,
      },
      ensureDoc(ref, 'text'),
      near,
    );
  } catch (e) {
    toast.error(errorMessage(e));
  }
}

/** Opens the file history of the active document of editor tab `tabId`. */
export function openFileHistory(tabId: string): void {
  useEditor.setState({ quickOpen: { tabId, mode: 'history' } });
}
