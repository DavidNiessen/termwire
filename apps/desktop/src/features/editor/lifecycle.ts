// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Editor tabs and their workspaces: closing a tab asks about unsaved files that only it shows
 * and frees its documents; locking the vault forgets everything.
 */
import { useApp } from '@/stores/app';

import { useFilesStore } from '../files/store';
import { resetLsp } from './lsp/manager';
import { clearMediaUrls } from './media';
import { collect, confirmDiscard, disposeAll, unsavedOnlyIn } from './documents';
import { dropWorkspace, resetEditor, useEditor } from './store';

/** Asks about unsaved files of editor tabs `ids` before they close. Resolves `true` to go on. */
export async function confirmCloseEditors(ids: string[]): Promise<boolean> {
  const dirty = [...new Set(ids.flatMap((id) => unsavedOnlyIn(id)))];
  return dirty.length === 0 || confirmDiscard(dirty);
}

let watching = false;

/** Frees the workspace of every editor tab that is gone (however it was closed). */
export function watchEditorTabs(): () => void {
  if (watching) return () => undefined;
  watching = true;
  const unsubscribe = useApp.subscribe((s, prev) => {
    if (s.tabs === prev.tabs) return;
    const open = new Set(s.tabs.map((t) => t.id));
    for (const id of Object.keys(useEditor.getState().workspaces)) {
      if (!open.has(id)) collect(dropWorkspace(id));
    }
  });
  return () => {
    watching = false;
    unsubscribe();
  };
}

/** Forgets every document and workspace (vault lock). */
export function resetEditorState(): void {
  resetLsp();
  disposeAll();
  resetEditor();
  clearMediaUrls();
  // The Files tab forgets where it was (hosts and sessions belong to the locked vault).
  useFilesStore.setState({ source: { type: 'local' }, path: null, back: [], forward: [] });
}
