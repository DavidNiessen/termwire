// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * File explorers: what they show. A file explorer is a tab of its own or a pane of a split tab
 * (next to terminals and other file explorers, see `features/workspaces`); each shows a place
 * (this device, a saved host over SFTP, or a container) at a folder. The place lives in the explorer's tab
 * entry (`ExplorerTab` in the app store), so every explorer keeps its own and it comes back
 * with the tab (reopen closed tab, restore after unlock).
 */
import { create } from 'zustand';

import { containerKey, hostOf, type PlacedContainer } from '@/features/containers/model';
import { newId, type Host } from '@/lib/ipc';
import i18n from '@/lib/i18n';
import { queryClient } from '@/lib/queries';
import { useApp, type ExplorerTab, type Tab } from '@/stores/app';

/** A place and the folder shown there (`null`: the home folder). */
export type PaneSource =
  | { kind: 'local'; path: string | null }
  | { kind: 'remote'; hostId: string; path: string | null }
  | ({ kind: 'container'; path: string | null } & PlacedContainer);

/** This device, at the home folder. */
export const LOCAL: PaneSource = { kind: 'local', path: null };

/**
 * Identifies the place of a pane (`'local'`, the host id or the container's key), whatever
 * folder it shows.
 */
export function placeKey(s: PaneSource): string {
  if (s.kind === 'container') return `container:${containerKey(s)}`;
  return s.kind === 'local' ? 'local' : s.hostId;
}

/** Whether two panes show the same place (not necessarily the same folder). */
export function samePlace(a: PaneSource, b: PaneSource): boolean {
  return placeKey(a) === placeKey(b);
}

/**
 * Where a file explorer split off another one opens: this device beside a host (to copy files
 * between them), otherwise the home folder of the same place.
 */
export function splitPlace(place: PaneSource): PaneSource {
  return place.kind === 'local' ? { ...place, path: null } : LOCAL;
}

/**
 * What a place is called: "This device", the host's label, or a container's name (and the
 * host it runs on).
 */
export function placeName(
  place: PaneSource,
  hosts: readonly Host[] | undefined = queryClient.getQueryData<Host[]>(['hosts']),
): string {
  if (place.kind === 'local') return i18n.t('sftp.local');
  if (place.kind === 'container') {
    const hostId = hostOf(place.place);
    const host = hostId ? hosts?.find((h) => h.id === hostId) : undefined;
    return host
      ? `${place.container.label} · ${host.label || host.address}`
      : place.container.label;
  }
  return hosts?.find((h) => h.id === place.hostId)?.label ?? i18n.t('sftp.remote');
}

/** The explorer's title: the place, and the folder shown there once it is known. */
export function explorerTitle(place: string, dir: string | null): string {
  if (!dir) return place;
  const folder = dir.split(/[\\/]/).filter(Boolean).pop() ?? dir;
  return `${place}: ${folder}`;
}

/** A new file explorer (not opened yet) showing `place`. */
export function explorerTab(place: PaneSource, title: string = placeName(place)): ExplorerTab {
  return { id: newId(), kind: 'explorer', title, place };
}

function explorer(id: string, tabs: Tab[] = useApp.getState().tabs): ExplorerTab | null {
  const tab = tabs.find((t) => t.id === id);
  return tab?.kind === 'explorer' ? tab : null;
}

/** What file explorer `id` (a tab or a pane) shows, if there is one. */
export function paneOf(id: string): PaneSource | null {
  return explorer(id)?.place ?? null;
}

/** Shows `place` in file explorer `id`. */
export function setPlace(id: string, place: PaneSource): void {
  if (explorer(id)) useApp.getState().updateTab(id, { place });
}

/** Opens a new file explorer tab showing `place`; returns its id. */
export function openExplorer(place: PaneSource): string {
  const tab = explorerTab(place);
  useApp.getState().openTab(tab);
  return tab.id;
}

/** A folder a file explorer has listed, on place `place` (see {@link placeKey}). */
export interface ShownDir {
  place: string;
  path: string;
}

/**
 * The folders file explorers show, by explorer id, once their listing has loaded (`place.path`
 * is `null` for the home folder until then). Copying to another pane uses them as its target.
 */
export const useShownDirs = create<{ dirs: Record<string, ShownDir> }>()(() => ({ dirs: {} }));

/** Records that file explorer `id` shows folder `path` of `place`. */
export function setShownDir(id: string, place: PaneSource, path: string): void {
  const key = placeKey(place);
  useShownDirs.setState((s) => {
    const cur = s.dirs[id];
    return cur?.place === key && cur.path === path
      ? s
      : { dirs: { ...s.dirs, [id]: { place: key, path } } };
  });
}

/**
 * The folder an explorer showing `place` shows: the one it was asked to show, or for the home
 * folder the one it listed (`shown`, if on that place).
 */
export function dirOn(place: PaneSource, shown: ShownDir | undefined): string | null {
  return place.path ?? (shown?.place === placeKey(place) ? shown.path : null);
}

/** The folder file explorer `id` shows (`null`: unknown, or no such explorer). */
export function shownDir(id: string): string | null {
  const place = paneOf(id);
  return place ? dirOn(place, useShownDirs.getState().dirs[id]) : null;
}

/** The other file explorer panes of the split that explorer `id` is a pane of. */
export function siblingExplorers(id: string, tabs: Tab[] = useApp.getState().tabs): ExplorerTab[] {
  const self = explorer(id, tabs);
  const ws = self?.workspace ? tabs.find((t) => t.id === self.workspace) : undefined;
  if (ws?.kind !== 'workspace') return [];
  return ws.panes.flatMap((p) => {
    const other = p === id ? null : explorer(p, tabs);
    return other ? [other] : [];
  });
}

/** Activates file explorer `id`: its tab, or its split with the pane focused. */
export function showExplorer(id: string): void {
  const s = useApp.getState();
  const tab = explorer(id);
  const ws = tab?.workspace ? s.tabs.find((t) => t.id === tab.workspace) : undefined;
  if (ws?.kind === 'workspace') {
    s.activate(ws.id);
    s.focusPane(ws.id, id);
  } else if (tab) {
    s.activate(id);
  }
}

/**
 * Shows folder `place.path` in a file explorer: the one in view (the active tab, or the split's
 * focused pane, then its other panes) or another one on that place already (it moves to the
 * folder), otherwise a new tab.
 */
export function revealInExplorer(place: PaneSource): string {
  const { tabs, activeTab } = useApp.getState();
  const active = tabs.find((t) => t.id === activeTab);
  const inView = (t: ExplorerTab) =>
    t.id === activeTab || (active?.kind === 'workspace' && t.workspace === active.id);
  const focused = (t: ExplorerTab) =>
    t.id === activeTab || (active?.kind === 'workspace' && active.focused === t.id);
  const candidates = tabs.filter(
    (t): t is ExplorerTab => t.kind === 'explorer' && samePlace(t.place, place),
  );
  const rank = (t: ExplorerTab) => (focused(t) ? 0 : inView(t) ? 1 : 2);
  const best = [...candidates].sort((a, b) => rank(a) - rank(b))[0];
  if (!best) return openExplorer(place);
  setPlace(best.id, place);
  showExplorer(best.id);
  return best.id;
}
