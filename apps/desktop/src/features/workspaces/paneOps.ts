// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Split-tab operations on the tab list, kept pure so they can be tested: each takes the tabs
 * and the active tab id and returns new ones (or `null` when the operation does not apply).
 *
 * A split tab is a `workspace` tab whose `layout` is a pane tree; its panes (terminals and file
 * explorers) stay in the tab list with `workspace` set to the split's id, hidden from the tab
 * bar. A split left with one pane turns back into that pane's own tab.
 */
import { isHiddenPane, isPaneTab, type PaneTab, type Tab, type WorkspaceTab } from '@/stores/app';

import {
  MAX_PANES,
  contains,
  focusAfterClose,
  insertAt,
  leaf,
  leaves,
  moveLeaf,
  reinsertLeaf,
  removeLeaf,
  replaceLeaf,
  type DropZone,
  type PaneNode,
  type PaneSpot,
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

/** Where a tab stood in the tab bar: between two tabs, at a position (see `placeAtSpot`). */
export interface TabSpot {
  /** The tab left of it, if any. */
  after: string | null;
  /** The tab right of it, if any. */
  before: string | null;
  /** Its position among the tabs of the tab bar. */
  index: number;
}

/** Where tab `id` stands in the tab bar. */
export function tabSpotOf(tabs: Tab[], id: string): TabSpot {
  const visible = tabs.filter((t) => !isHiddenPane(t));
  const index = visible.findIndex((t) => t.id === id);
  return {
    after: visible[index - 1]?.id ?? null,
    before: visible[index + 1]?.id ?? null,
    index: Math.max(0, index),
  };
}

/**
 * Moves tab `id` back to where it stood (`spot`): right of the tab that was left of it, else
 * left of the one that was right of it, else at the same position.
 */
export function placeAtSpot(tabs: Tab[], id: string, spot: TabSpot): Tab[] {
  const visible = tabs.filter((t) => !isHiddenPane(t) && t.id !== id);
  const at = (other: string | null) => (other ? visible.findIndex((t) => t.id === other) : -1);
  const after = at(spot.after);
  const before = at(spot.before);
  const next =
    after >= 0
      ? (visible[after + 1] ?? null)
      : before >= 0
        ? (visible[before] ?? null)
        : (visible[spot.index] ?? null);
  return placeTab(tabs, id, next?.id ?? null);
}

/**
 * Puts closed pane `pane` (a new terminal, file explorer or editor) back into a split where it
 * stood (`spot`): its split `wsId`, else the split its sibling panes are in now, else a new
 * split `newWsId` (titled `title`) around the sibling that is a tab of its own again. `null`
 * when there is none of these, or the split is full.
 */
export function reopenPaneTabs(
  s: TabsState,
  pane: PaneTab,
  wsId: string,
  spot: PaneSpot,
  newWsId: string,
  title?: { title: string; customTitle?: boolean | undefined },
): TabsState | null {
  const find = (id: string) => s.tabs.find((t) => t.id === id);
  let ws = find(wsId);
  if (ws?.kind !== 'workspace') {
    ws = undefined;
    for (const id of spot.sibling) {
      const t = find(id);
      const owner = isPaneTab(t) && t.workspace ? find(t.workspace) : undefined;
      if (owner?.kind === 'workspace') {
        ws = owner;
        break;
      }
    }
  }
  if (ws?.kind === 'workspace') {
    if (ws.panes.length >= MAX_PANES) return null;
    const next = withLayout(
      { ...ws, focused: pane.id, zoomed: null },
      reinsertLeaf(ws.layout, pane.id, spot),
    );
    return {
      tabs: [...replace(s.tabs, next), { ...pane, workspace: ws.id }],
      activeTab: ws.id,
    };
  }
  // The split turned back into a tab when the pane closed: it becomes a split again.
  const host = spot.sibling.map(find).find((t) => isPaneTab(t) && !t.workspace);
  if (!isPaneTab(host)) return null;
  const created = newWorkspace(
    newWsId,
    title?.customTitle ? title.title : host.title,
    reinsertLeaf(leaf(host.id), pane.id, spot),
    pane.id,
  );
  const next: WorkspaceTab = title?.customTitle ? { ...created, customTitle: true } : created;
  return {
    tabs: [
      ...s.tabs.flatMap((t) => (t.id === host.id ? [next, { ...host, workspace: newWsId }] : [t])),
      { ...pane, workspace: newWsId },
    ],
    activeTab: newWsId,
  };
}
