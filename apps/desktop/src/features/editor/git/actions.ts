// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Opening a change from the Changes view: a comparison of the file's staged version with the
 * file (unstaged changes), of the committed version with the staged one (staged changes), the
 * file itself (untracked) or its last version, read-only (deleted). And a version from a
 * file's history compared with the file as it is now.
 */
import { toast } from 'sonner';

import { commands, errorMessage, type GitFile, type GitLogEntry } from '@/lib/ipc';
import i18n from '@/lib/i18n';
import type { FileRef } from '@/stores/app';

import { ensureDoc, newSnapshot } from '../documents';
import { showDiff } from '../diff';
import { fileName, languageFor } from '../fileTypes';
import { openDoc, openInEditor } from '../open';
import { docKey, useEditor } from '../store';
import { shortHash } from './format';
import { joinRepoPath, type Repo } from './status';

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
