// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Editor tabs and their workspaces: closing a tab asks about unsaved files that only it shows
 * and frees its documents; locking the vault forgets everything.
 */
import { getCurrentWindow } from '@tauri-apps/api/window';

import { hasNativeDialogs } from '@/lib/ipc';
import { useApp } from '@/stores/app';

import { useFilesStore } from '../files/store';
import { resetGit } from './git/status';
import { resetLsp } from './lsp/manager';
import { clearMediaUrls } from './media';
import { collect, confirmDiscard, disposeAll, forgetClosedFiles, unsavedOnlyIn } from './documents';
import { dropWorkspace, resetEditor, useEditor } from './store';
import { releaseAll } from './waiters';

/** Asks about unsaved files of editor tabs `ids` before they close. Resolves `true` to go on. */
export async function confirmCloseEditors(ids: string[]): Promise<boolean> {
  const dirty = [...new Set(ids.flatMap((id) => unsavedOnlyIn(id)))];
  return dirty.length === 0 || confirmDiscard(dirty);
}

/** Asks about every unsaved file (locking by hand, closing the window). `true` to go on. */
export async function confirmUnsavedAll(): Promise<boolean> {
  const dirty = Object.values(useEditor.getState().docs)
    .filter((d) => d.dirty)
    .map((d) => d.id);
  return dirty.length === 0 || confirmDiscard(dirty);
}

/** Closing the window asks about unsaved files first (desktop app only). */
export function guardWindowClose(): () => void {
  if (!hasNativeDialogs()) return () => undefined;
  let asking = false;
  const unlisten = getCurrentWindow().onCloseRequested(async (event) => {
    if (!Object.values(useEditor.getState().docs).some((d) => d.dirty)) return;
    event.preventDefault();
    if (asking) return;
    asking = true;
    try {
      if (await confirmUnsavedAll()) await getCurrentWindow().destroy();
    } finally {
      asking = false;
    }
  });
  return () => void unlisten.then((f) => f());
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
  // Programs waiting for files (`termwire --wait`) carry on: the files close now.
  releaseAll();
  forgetClosedFiles();
  resetLsp();
  disposeAll();
  resetEditor();
  resetGit();
  clearMediaUrls();
  // The Files tab forgets where it was (hosts and sessions belong to the locked vault).
  useFilesStore.setState({ source: { type: 'local' }, path: null, back: [], forward: [] });
}
