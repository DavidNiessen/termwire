// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Split-tab operations on the tab list, kept pure so they can be tested: each takes the tabs
 * and the active tab id and returns new ones (or `null` when the operation does not apply).
 *
 * A split tab is a `workspace` tab whose `layout` is a pane tree; its panes (terminals and file
 * explorers) stay in the tab list with `workspace` set to the split's id, hidden from the tab
 * bar. A split left with one pane turns back into that pane's own tab.
 */
import { isPaneTab, type PaneTab, type Tab, type WorkspaceTab } from '@/stores/app';

import {
  MAX_PANES,
  contains,
  focusAfterClose,
  insertAt,
  leaf,
  leaves,
  moveLeaf,
  removeLeaf,
  replaceLeaf,
  type DropZone,
  type PaneNode,
  type Side,
} from './paneTree';

export interface TabsState {
  tabs: Tab[];
  activeTab: string;
}

/** `ws` with a new layout; its pane list, focus and zoom follow the layout. */
export function withLayout(ws: WorkspaceTab, layout: PaneNode): WorkspaceTab {
  const panes = leaves(layout);
  return {
    ...ws,
    layout,
    panes,
    focused: ws.focused && panes.includes(ws.focused) ? ws.focused : (panes[0] ?? null),
    zoomed: ws.zoomed && panes.includes(ws.zoomed) ? ws.zoomed : null,
  };
}

/** A new split tab. */
export function newWorkspace(
  id: string,
  title: string,
  layout: PaneNode,
  focused: string | null = null,
): WorkspaceTab {
  const panes = leaves(layout);
  return {
    id,
    kind: 'workspace',
    title,
    panes,
    layout,
    zoomed: null,
    broadcast: false,
    focused: focused ?? panes[0] ?? null,
    templateId: null,
  };
}

const replace = (tabs: Tab[], tab: Tab): Tab[] => tabs.map((t) => (t.id === tab.id ? tab : t));

/** Moves entry `id` to position `index` of the list without it. */
function moveTo(tabs: Tab[], id: string, index: number): Tab[] {
  const entry = tabs.find((t) => t.id === id);
  if (!entry) return tabs;
  const rest = tabs.filter((t) => t.id !== id);
  rest.splice(Math.max(0, Math.min(index, rest.length)), 0, entry);
  return rest;
}

/**
 * Turns split `wsId` back into a plain tab if it has one pane left (in the split's place).
 * Returns the new tabs and the id that now stands for the split.
 */
function collapse(tabs: Tab[], wsId: string): { tabs: Tab[]; id: string } {
  const ws = tabs.find((t) => t.id === wsId);
  if (ws?.kind !== 'workspace' || ws.panes.length !== 1) return { tabs, id: wsId };
  const lastId = ws.panes[0] ?? '';
  const last = tabs.find((t) => t.id === lastId);
  if (!isPaneTab(last)) return { tabs, id: wsId };
  const plain: PaneTab = { ...last, workspace: undefined };
  return {
    tabs: tabs.filter((t) => t.id !== lastId).map((t) => (t.id === wsId ? plain : t)),
    id: lastId,
  };
}

/**
 * Splits `target` (a terminal or file explorer tab, a pane, or a split tab's focused pane) and
 * puts the new `pane` (a terminal or file explorer) on `side` of it. A plain tab becomes a
 * split tab with id `wsId`.
 */
export function splitTabs(
  s: TabsState,
  target: string,
  side: Side,
  pane: PaneTab,
  wsId: string,
): TabsState | null {
  const tab = s.tabs.find((t) => t.id === target);
  if (tab?.kind === 'workspace') {
    const focused = tab.focused ?? tab.panes[0];
    return focused ? splitTabs(s, focused, side, pane, wsId) : null;
  }
  if (!isPaneTab(tab)) return null;
  if (tab.workspace) {
    const ws = s.tabs.find((t) => t.id === tab.workspace);
    if (ws?.kind !== 'workspace' || ws.panes.length >= MAX_PANES) return null;
    const next = withLayout(
      { ...ws, focused: pane.id, zoomed: null },
      insertAt(ws.layout, tab.id, side, leaf(pane.id)),
    );
    return {
      tabs: [...replace(s.tabs, next), { ...pane, workspace: ws.id }],
      activeTab: ws.id,
    };
  }
  const ws = newWorkspace(wsId, tab.title, insertAt(leaf(tab.id), tab.id, side, leaf(pane.id)));
  ws.focused = pane.id;
  return {
    // The split takes the tab's place in the tab bar.
    tabs: [
      ...s.tabs.flatMap((t) => (t.id === tab.id ? [ws, { ...tab, workspace: wsId }] : [t])),
      { ...pane, workspace: wsId },
    ],
    activeTab: wsId,
  };
}

/** Removes pane `paneId` from split `wsId` (its terminal or file explorer goes too). */
export function closePaneTabs(s: TabsState, wsId: string, paneId: string): TabsState | null {
  const ws = s.tabs.find((t) => t.id === wsId);
  if (ws?.kind !== 'workspace' || !ws.panes.includes(paneId)) return null;
  const layout = removeLeaf(ws.layout, paneId);
  if (!layout) return null;
  const focused = ws.focused === paneId ? focusAfterClose(ws.layout, paneId) : ws.focused;
  const next = withLayout({ ...ws, focused }, layout);
  const out = collapse(
    replace(
      s.tabs.filter((t) => t.id !== paneId),
      next,
    ),
    wsId,
  );
  return { tabs: out.tabs, activeTab: s.activeTab === wsId ? out.id : s.activeTab };
}

/**
 * Takes pane `paneId` out of split `wsId` into a tab of its own, placed before tab `beforeId`
 * (or last), and activates it.
 */
export function detachPaneTabs(
  s: TabsState,
  wsId: string,
  paneId: string,
  beforeId: string | null,
): TabsState | null {
  const ws = s.tabs.find((t) => t.id === wsId);
  const pane = s.tabs.find((t) => t.id === paneId);
  if (ws?.kind !== 'workspace' || !isPaneTab(pane) || !ws.panes.includes(paneId)) {
    return null;
  }
  const layout = removeLeaf(ws.layout, paneId);
  if (!layout) return null;
  const focused = ws.focused === paneId ? focusAfterClose(ws.layout, paneId) : ws.focused;
  const tabs = replace(replace(s.tabs, withLayout({ ...ws, focused }, layout)), {
    ...pane,
    workspace: undefined,
  });
  return { tabs: collapse(placeTab(tabs, paneId, beforeId), wsId).tabs, activeTab: paneId };
}

/**
 * Drops `source` (a tab, a split tab or a pane) on `zone` of pane `targetPane` in tab
 * `targetTab`. An edge puts it next to the pane; the centre swaps the two, the replaced pane
 * taking the source's place. A plain target tab becomes a split tab with id `wsId`.
 */
export function dropTabs(
  s: TabsState,
  source: string,
  targetTab: string,
  targetPane: string,
  zone: DropZone,
  wsId: string,
): TabsState | null {
  const find = (id: string) => s.tabs.find((t) => t.id === id);
  const src = find(source);
  const tgt = find(targetTab);
  if (!src || !tgt || source === targetTab || source === targetPane) return null;

  // Where it goes.
  let ws: WorkspaceTab;
  let created = false;
  if (tgt.kind === 'workspace') {
    if (!tgt.panes.includes(targetPane)) return null;
    ws = tgt;
  } else if (isPaneTab(tgt) && !tgt.workspace && targetPane === tgt.id) {
    if (zone === 'center') return null;
    ws = newWorkspace(wsId, tgt.title, leaf(tgt.id));
    created = true;
  } else {
    return null;
  }

  // What moves.
  let node: PaneNode;
  let origin: WorkspaceTab | null = null;
  if (src.kind === 'workspace') {
    if (contains(src.layout, targetPane)) return null;
    node = src.layout;
  } else if (isPaneTab(src)) {
    if (src.workspace) {
      const o = find(src.workspace);
      if (o?.kind !== 'workspace') return null;
      origin = o;
    }
    node = leaf(src.id);
  } else {
    return null;
  }

  // Within one split: rearrange.
  if (origin?.id === ws.id) {
    const layout = moveLeaf(ws.layout, src.id, targetPane, zone);
    return {
      tabs: replace(s.tabs, withLayout({ ...ws, focused: src.id, zoomed: null }, layout)),
      activeTab: ws.id,
    };
  }

  const moved = leaves(node);
  const swap = zone === 'center';
  if (ws.panes.length + moved.length - (swap ? 1 : 0) > MAX_PANES) return null;
  const layout = swap
    ? replaceLeaf(ws.layout, targetPane, node)
    : insertAt(ws.layout, targetPane, zone, node);
  const focus = src.kind === 'workspace' ? (src.focused ?? moved[0] ?? null) : src.id;
  const next = withLayout({ ...ws, focused: focus, zoomed: null }, layout);

  let tabs = [...s.tabs];
  if (created) {
    // The target tab becomes the split, in its place.
    tabs = [
      ...tabs.flatMap((t) => (t.id === tgt.id ? [next, { ...tgt, workspace: next.id }] : [t])),
    ];
  } else {
    tabs = replace(tabs, next);
  }
  for (const id of moved) {
    const t = tabs.find((x) => x.id === id);
    if (isPaneTab(t)) tabs = replace(tabs, { ...t, workspace: next.id });
  }
  const displaced = swap ? tabs.find((t) => t.id === targetPane) : undefined;

  if (origin) {
    // A pane of another split: the swapped pane takes its place there, or it just leaves.
    const originLayout = displaced
      ? replaceLeaf(origin.layout, src.id, leaf(targetPane))
      : removeLeaf(origin.layout, src.id);
    if (isPaneTab(displaced)) tabs = replace(tabs, { ...displaced, workspace: origin.id });
    if (originLayout) {
      const focused =
        origin.focused === src.id
          ? displaced
            ? targetPane
            : focusAfterClose(origin.layout, src.id)
          : origin.focused;
      tabs = collapse(
        replace(tabs, withLayout({ ...origin, focused }, originLayout)),
        origin.id,
      ).tabs;
    }
  } else {
    // A tab or a whole split: it leaves the tab bar, a swapped pane takes its place there.
    if (isPaneTab(displaced)) {
      tabs = placeTab(replace(tabs, { ...displaced, workspace: undefined }), displaced.id, src.id);
    }
    if (src.kind === 'workspace') tabs = tabs.filter((t) => t.id !== src.id);
  }
  return { tabs, activeTab: next.id };
}

/** Moves tab `id` in the tab list to just before tab `beforeId` (or to the end). */
export function placeTab(tabs: Tab[], id: string, beforeId: string | null): Tab[] {
  if (id === beforeId) return tabs;
  const without = tabs.filter((t) => t.id !== id);
  const at = beforeId ? without.findIndex((t) => t.id === beforeId) : -1;
  return moveTo(tabs, id, at < 0 ? without.length : at);
}
