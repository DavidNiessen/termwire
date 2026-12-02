// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Files and folders dropped from the system's file manager onto an editor tab open there:
 * files in the editor, folders as the editor tab's folder (or in a tab of their own). Dropped
 * paths are on this device.
 */
import { getCurrentWebview, type DragDropEvent } from '@tauri-apps/api/webview';
import { create } from 'zustand';

import { commands } from '@/lib/ipc';
import { useApp } from '@/stores/app';

import { physicalToClient } from '../sftp/dnd';
import { openFolder, openInEditor, setRoot } from './open';

/** At most this many dropped files open at once. */
const MAX_FILES = 20;

/** The editor tab a drop from the system is over (for the highlight). */
export const useEditorDrop = create<{ over: string | null }>()(() => ({ over: null }));

/** The editor tab under a viewport point, if any. */
function editorTabAt(x: number, y: number): string | null {
  const el = document.elementFromPoint(x, y);
  return el?.closest<HTMLElement>('[data-editor-tab]')?.dataset.editorTab ?? null;
}

async function openDropped(tabId: string, paths: string[]): Promise<void> {
  const local = { type: 'local' as const };
  const tab = useApp.getState().tabs.find((t) => t.id === tabId);
  // Files of this device join the tab only if it shows this device (or no folder).
  const sameMachine = tab?.kind === 'editor' && (!tab.root || tab.root.source.type === 'local');
  // The first folder becomes the folder of a tab without one; others open tabs of their own.
  let needsRoot = tab?.kind === 'editor' && tab.root === null;
  for (const path of paths.slice(0, MAX_FILES)) {
    const entry = await commands.fsStat(local, path).catch(() => null);
    if (!entry) continue;
    if (entry.kind === 'dir') {
      if (needsRoot) {
        setRoot(tabId, { source: local, path });
        needsRoot = false;
      } else openFolder(local, path);
    } else {
      openInEditor({ source: local, path, ...(sameMachine ? { tabId } : {}) });
    }
  }
}

/** Handles one drag-drop event of the webview. */
export function handleEditorDrop(ev: DragDropEvent, ratio = window.devicePixelRatio): void {
  if (ev.type === 'leave') {
    useEditorDrop.setState({ over: null });
    return;
  }
  const { x, y } = physicalToClient(ev.position, ratio);
  const tabId = editorTabAt(x, y);
  if (ev.type !== 'drop') {
    if (useEditorDrop.getState().over !== tabId) useEditorDrop.setState({ over: tabId });
    return;
  }
  useEditorDrop.setState({ over: null });
  if (tabId && ev.paths.length > 0) void openDropped(tabId, [...ev.paths]);
}

/** Listens for drops from the system while an editor tab shows; returns the unsubscribe. */
export function listenEditorDrops(): () => void {
  let unlisten: (() => void) | null = null;
  let disposed = false;
  try {
    void getCurrentWebview()
      .onDragDropEvent((e) => handleEditorDrop(e.payload))
      .then((u) => {
        if (disposed) u();
        else unlisten = u;
      })
      .catch(() => undefined);
  } catch {
    // Not running inside Tauri (plain browser without the mock).
  }
  return () => {
    disposed = true;
    unlisten?.();
    useEditorDrop.setState({ over: null });
  };
}
