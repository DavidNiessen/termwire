// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Moving a file between editor panes by dragging its tab: onto the tab bar (an editor tab of
 * its own), onto another editor pane (it moves there), or onto a pane's edge (a new editor pane
 * on that side). An editor pane whose last file leaves closes (see `watchEditorTabs`).
 */
import { newId } from '@/lib/ipc';
import { useApp } from '@/stores/app';

import type { DropZone } from '../workspaces/paneTree';
import { editorPane, openEditorTab, revealPane } from './open';
import { discardPane, moveDoc, paneState, removeFromPane, showDoc } from './store';

/**
 * Takes document `docId` out of editor pane `from` into a new editor tab placed before tab
 * `beforeId` (or last). Returns the new tab's id.
 */
export function docToTab(docId: string, from: string, beforeId: string | null): string {
  const root = paneState(from)?.root ?? null;
  const id = openEditorTab(root, [docId], { beforeId });
  removeFromPane(from, docId);
  return id;
}

/** Moves document `docId` from editor pane `from` into editor pane `to`, before `beforeId`. */
export function docToPane(
  docId: string,
  from: string,
  to: string,
  beforeId: string | null,
): string {
  moveDoc(from, to, docId, beforeId);
  revealPane(to);
  return to;
}

/**
 * Moves document `docId` from editor pane `from` into a new editor pane on side `zone` of pane
 * `targetPane` in tab `targetTab`. Returns the new pane's id, or `null` if it cannot go there.
 */
export function docToSplit(
  docId: string,
  from: string,
  targetTab: string,
  targetPane: string,
  zone: DropZone,
): string | null {
  const source = paneState(from);
  // A pane's only file cannot be split off next to itself.
  if (targetPane === from && (source?.docs.length ?? 0) < 2) return null;
  const pane = editorPane(source?.root ?? null);
  showDoc(pane.id, docId, false);
  useApp.setState((s) => ({ tabs: [...s.tabs, pane] }));
  useApp.getState().dropOnPane(pane.id, targetTab, targetPane, zone, newId());
  const placed = useApp.getState().tabs.find((t) => t.id === pane.id);
  if (placed?.kind !== 'editor' || !placed.workspace) {
    useApp.setState((s) => ({ tabs: s.tabs.filter((t) => t.id !== pane.id) }));
    discardPane(pane.id);
    return null;
  }
  removeFromPane(from, docId);
  revealPane(pane.id);
  return pane.id;
}
