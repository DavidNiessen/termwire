// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Editor panes and their documents: closing a pane asks about unsaved files that only it shows
 * and frees its documents, a pane whose last file closed closes, a pane's title follows the
 * file it shows, and locking the vault forgets everything.
 */
import { getCurrentWindow } from '@tauri-apps/api/window';

import { hasNativeDialogs } from '@/lib/ipc';
import { setEditorReopener, useApp, type FileRef, type Tab } from '@/stores/app';

import { useExplorer } from '../explorer/store';
import { resetGit } from './git/status';
import { resetLsp } from './lsp/manager';
import { clearMediaUrls } from './media';
import { clearHistory } from './navigation/history';
import { closeNavPopup } from './navigation/navigate';
import {
  autoSaveAll,
  collect,
  confirmDiscard,
  disposeAll,
  ensureDoc,
  forgetClosedFiles,
} from './documents';
import { dropPane, ensurePane, resetEditor, showDoc, useEditor } from './store';
import { releaseAll } from './waiters';

/** The editor panes of tab `id`: itself if it is one, or those of a split. */
export function editorPanesOf(id: string, tabs: Tab[] = useApp.getState().tabs): string[] {
  const tab = tabs.find((t) => t.id === id);
  if (tab?.kind === 'editor') return [id];
  if (tab?.kind !== 'workspace') return [];
  return tab.panes.filter((p) => tabs.some((t) => t.id === p && t.kind === 'editor'));
}

/**
 * Asks about unsaved files of tabs or panes `ids` (editors, or splits with editors) before
 * they close. Resolves `true` to go on.
 */
export async function confirmCloseEditors(ids: string[]): Promise<boolean> {
  const dirty = unsavedIn(ids);
  return dirty.length === 0 || confirmDiscard(dirty);
}

/** Unsaved files of tabs or panes `ids` that no other editor pane keeps open. */
export function unsavedIn(ids: string[]): string[] {
  const panes = new Set(ids.flatMap((id) => editorPanesOf(id)));
  const state = useEditor.getState();
  const others = Object.entries(state.panes).filter(([id]) => !panes.has(id));
  return [...new Set([...panes].flatMap((p) => state.panes[p]?.docs ?? []))].filter(
    (d) => state.docs[d]?.dirty && !others.some(([, p]) => p.docs.includes(d)),
  );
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

/** Closes editor pane `id`: a pane of a split leaves it, an editor tab closes. */
function closeEditorPane(id: string): void {
  const s = useApp.getState();
  const tab = s.tabs.find((t) => t.id === id);
  if (tab?.kind !== 'editor') return;
  if (tab.workspace) s.closePane(tab.workspace, id);
  else s.closeTab(id);
}

/** The files a closing editor pane shows, for "Reopen closed tab". */
function filesOf(id: string): { files: FileRef[]; active: number } {
  const { panes, docs } = useEditor.getState();
  const p = panes[id];
  const files = (p?.docs ?? []).flatMap((d) => {
    const ref = docs[d]?.ref;
    return ref ? [ref] : [];
  });
  const activeRef = p?.active ? docs[p.active]?.ref : null;
  return { files, active: activeRef ? files.indexOf(activeRef) : -1 };
}

/** Opens the files of an editor pane that "Reopen closed tab" brought back. */
function reopenFiles(
  id: string,
  files: FileRef[] | undefined,
  active: number | undefined,
  root: FileRef | null,
) {
  ensurePane(id, root);
  const ids = (files ?? []).map((f) => ensureDoc(f));
  for (const d of ids) showDoc(id, d, false);
  const shown = ids[active ?? -1];
  if (shown) showDoc(id, shown, false);
}

let watching = false;

/**
 * Keeps editor panes and the tab list in step: frees the documents of panes that are gone
 * (however they were closed), closes panes whose last file closed, and names each pane after
 * the file it shows. Auto saves when the window loses focus.
 */
export function watchEditorTabs(): () => void {
  if (watching) return () => undefined;
  watching = true;
  setEditorReopener((id, closed) => reopenFiles(id, closed.files, closed.active, closed.root));
  const offApp = useApp.subscribe((s, prev) => {
    if (s.tabs === prev.tabs) return;
    const open = new Set(s.tabs.map((t) => t.id));
    for (const id of Object.keys(useEditor.getState().panes)) {
      if (open.has(id)) continue;
      // Remember its files with the closed pane, so that it can come back with them.
      const { files, active } = filesOf(id);
      const closed = useApp.getState().closedTabs;
      if (closed.some((c) => c.id === id)) {
        useApp.setState({
          closedTabs:
            files.length > 0
              ? closed.map((c) =>
                  c.id === id && c.kind === 'editor' ? { ...c, files, active } : c,
                )
              : closed.filter((c) => c.id !== id),
        });
      }
      collect(dropPane(id));
    }
  });
  const offEditor = useEditor.subscribe((s, prev) => {
    if (s.panes === prev.panes && s.docs === prev.docs) return;
    const app = useApp.getState();
    for (const [id, p] of Object.entries(s.panes)) {
      const before = prev.panes[id];
      if (p.docs.length === 0) {
        // Its last file closed (or moved elsewhere): the pane goes too.
        if (before && before.docs.length > 0) closeEditorPane(id);
        continue;
      }
      const name = p.active ? s.docs[p.active]?.name : undefined;
      const tab = app.tabs.find((t) => t.id === id);
      if (name && tab?.kind === 'editor' && !tab.customTitle && tab.title !== name) {
        app.updateTab(id, { title: name });
      }
    }
  });
  // Auto save: the window lost focus (another app), or was hidden (minimized, mobile).
  const onBlur = () => void autoSaveAll();
  const onHidden = () => {
    if (document.hidden) void autoSaveAll();
  };
  window.addEventListener('blur', onBlur);
  document.addEventListener('visibilitychange', onHidden);
  return () => {
    watching = false;
    offApp();
    offEditor();
    window.removeEventListener('blur', onBlur);
    document.removeEventListener('visibilitychange', onHidden);
  };
}

/** Forgets every document and editor pane (vault lock). */
export function resetEditorState(): void {
  // Programs waiting for files (`termwire --wait`) carry on: the files close now.
  releaseAll();
  forgetClosedFiles();
  resetLsp();
  // Spots to go back to and an open declaration chooser name files of the locked vault.
  closeNavPopup();
  clearHistory();
  disposeAll();
  resetEditor();
  resetGit();
  clearMediaUrls();
  // The file explorer forgets a folder it was pointed at (hosts belong to the locked vault).
  useExplorer.getState().pin(null);
}
