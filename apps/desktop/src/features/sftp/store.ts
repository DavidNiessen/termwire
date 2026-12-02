// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * File explorer tabs: what their panes show. A tab has one pane, or two side by side once it
 * is split; each pane shows a place (this device, or a saved host over SFTP) at a folder. The
 * places live in the tab itself (`ExplorerTab` in the app store), so every tab keeps its own
 * and they come back with the tab (reopen closed tab, restore after unlock).
 */
import { newId, type Host } from '@/lib/ipc';
import i18n from '@/lib/i18n';
import { queryClient } from '@/lib/queries';
import { useApp, type ExplorerTab } from '@/stores/app';

/** A place and the folder shown there (`null`: the home folder). */
export type PaneSource =
  { kind: 'local'; path: string | null } | { kind: 'remote'; hostId: string; path: string | null };

export type Side = 'left' | 'right';

/** This device, at the home folder. */
export const LOCAL: PaneSource = { kind: 'local', path: null };

/** Identifies the place of a pane (`'local'` or the host id), whatever folder it shows. */
export function placeKey(s: PaneSource): string {
  return s.kind === 'local' ? 'local' : s.hostId;
}

/** Whether two panes show the same place (not necessarily the same folder). */
export function samePlace(a: PaneSource, b: PaneSource): boolean {
  return placeKey(a) === placeKey(b);
}

/**
 * Where the second pane of a split opens: this device beside a host (to copy files between
 * them), otherwise the home folder of the same place.
 */
export function splitPlace(left: PaneSource): PaneSource {
  return left.kind === 'remote' ? LOCAL : { ...left, path: null };
}

/** What a place is called: "This device" or the host's label. */
export function placeName(
  place: PaneSource,
  hosts: readonly Host[] | undefined = queryClient.getQueryData<Host[]>(['hosts']),
): string {
  if (place.kind === 'local') return i18n.t('sftp.local');
  return hosts?.find((h) => h.id === place.hostId)?.label ?? i18n.t('sftp.remote');
}

/** The tab's title: the place, and the folder shown there once it is known. */
export function explorerTitle(place: string, dir: string | null): string {
  if (!dir) return place;
  const folder = dir.split(/[\\/]/).filter(Boolean).pop() ?? dir;
  return `${place}: ${folder}`;
}

/** A new file explorer tab (not opened yet) showing `left`. */
export function explorerTab(
  left: PaneSource,
  title: string,
  right: PaneSource | null = null,
): ExplorerTab {
  return { id: newId(), kind: 'explorer', title, left, right };
}

function explorer(tabId: string): ExplorerTab | null {
  const tab = useApp.getState().tabs.find((t) => t.id === tabId);
  return tab?.kind === 'explorer' ? tab : null;
}

/** What pane `side` of tab `tabId` shows, if the tab has that pane. */
export function paneOf(tabId: string, side: Side): PaneSource | null {
  const tab = explorer(tabId);
  return tab ? tab[side] : null;
}

/** Shows `source` in pane `side` of tab `tabId`. */
export function setPane(tabId: string, side: Side, source: PaneSource): void {
  if (explorer(tabId)) useApp.getState().updateTab(tabId, { [side]: source });
}

/** Splits tab `tabId` into two panes (see {@link splitPlace}). */
export function splitTab(tabId: string): void {
  const tab = explorer(tabId);
  if (tab && !tab.right) useApp.getState().updateTab(tabId, { right: splitPlace(tab.left) });
}

/** Closes pane `side` of a split tab; the other pane fills the tab again. */
export function closeSplit(tabId: string, side: Side = 'right'): void {
  const tab = explorer(tabId);
  if (!tab?.right) return;
  useApp
    .getState()
    .updateTab(tabId, side === 'left' ? { left: tab.right, right: null } : { right: null });
}

/** Opens a new file explorer tab showing `place`; returns its id. */
export function openExplorer(place: PaneSource): string {
  const tab = explorerTab(place, placeName(place));
  useApp.getState().openTab(tab);
  return tab.id;
}

/**
 * Shows folder `place.path` in a file explorer tab: the active one or another tab that has a
 * pane on that place already (that pane moves to the folder), otherwise a new tab.
 */
export function revealInExplorer(place: PaneSource): string {
  const { tabs, activeTab } = useApp.getState();
  const candidates = tabs.filter((t): t is ExplorerTab => t.kind === 'explorer');
  const sorted = [
    ...candidates.filter((t) => t.id === activeTab),
    ...candidates.filter((t) => t.id !== activeTab),
  ];
  for (const tab of sorted) {
    const side: Side | null = samePlace(tab.left, place)
      ? 'left'
      : tab.right && samePlace(tab.right, place)
        ? 'right'
        : null;
    if (!side) continue;
    setPane(tab.id, side, place);
    useApp.getState().activate(tab.id);
    return tab.id;
  }
  return openExplorer(place);
}
