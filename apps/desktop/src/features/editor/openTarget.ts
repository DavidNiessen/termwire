// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Where a file opens, as in Warp: in the editor pane you are in or that the split you are in
 * already has, else as a split to the right of the terminal or file explorer you are in, else
 * as an editor tab of its own. Pure, so the rules can be tested.
 */
import { isPaneTab, type FileRef, type PaneTab, type Tab, type WorkspaceTab } from '@/stores/app';

import { isSameOrInside } from '../sftp/paths';
import { MAX_PANES } from '../workspaces/paneTree';
import { sameSource } from './store';

export type OpenTarget =
  /** An editor pane that is open already (a pane of a split, or an editor tab). */
  | { kind: 'pane'; id: string }
  /** A new editor pane to the right of pane (or plain tab) `nextTo`. */
  | { kind: 'split'; nextTo: string }
  /** An editor tab of its own: `id`, or a new one (`null`). */
  | { kind: 'tab'; id: string | null };

export interface TargetQuery {
  /** Open in this editor pane. */
  tabId?: string | undefined;
  /** The tab or pane the request came from (a terminal, a file explorer, an editor…). */
  near?: string | undefined;
}

/** Whether folder `root` holds file `ref`. */
export function holds(root: FileRef | null, ref: FileRef | null): boolean {
  return Boolean(
    root && ref && sameSource(root.source, ref.source) && isSameOrInside(root.path, ref.path),
  );
}

/**
 * The pane a request comes from: `near` (a split stands for its focused pane), else the active
 * tab's focused pane, else the active tab itself when it is a terminal, file explorer or editor.
 */
export function contextPane(tabs: Tab[], activeTab: string, near?: string): PaneTab | null {
  const find = (id: string | null | undefined) => (id ? tabs.find((t) => t.id === id) : undefined);
  const resolve = (tab: Tab | undefined): PaneTab | null => {
    if (tab?.kind === 'workspace') return resolve(find(tab.focused ?? tab.panes[0]));
    return isPaneTab(tab) ? tab : null;
  };
  return resolve(find(near)) ?? resolve(find(activeTab));
}

/**
 * Where a document (of file `ref`, or `null` for one without a file) opens; `lastEditor` names
 * the editor pane of a split that files go to (the one focused last).
 */
export function openTarget(
  tabs: Tab[],
  activeTab: string,
  ref: FileRef | null,
  query: TargetQuery,
  lastEditor: (ws: WorkspaceTab) => string | null,
): OpenTarget {
  const find = (id: string | null | undefined) => (id ? tabs.find((t) => t.id === id) : undefined);
  const asked = find(query.tabId);
  if (asked?.kind === 'editor') return { kind: 'pane', id: asked.id };

  const ctx = contextPane(tabs, activeTab, query.near);
  if (ctx?.kind === 'editor') return { kind: 'pane', id: ctx.id };
  const ws = find(ctx?.workspace);
  if (ctx && ws?.kind === 'workspace') {
    const editor = lastEditor(ws);
    if (editor && ws.panes.includes(editor) && find(editor)?.kind === 'editor') {
      return { kind: 'pane', id: editor };
    }
    if (ws.panes.length < MAX_PANES) return { kind: 'split', nextTo: ctx.id };
  } else if (ctx) {
    return { kind: 'split', nextTo: ctx.id };
  }

  // No terminal or file explorer to open beside: an editor tab of its own, the one whose
  // folder holds the file (the deepest) if there is one.
  const own = tabs
    .filter((t): t is Extract<Tab, { kind: 'editor' }> => t.kind === 'editor' && !t.workspace)
    .filter((t) => holds(t.root, ref))
    .sort((a, b) => (b.root?.path.length ?? 0) - (a.root?.path.length ?? 0));
  return { kind: 'tab', id: own[0]?.id ?? null };
}
