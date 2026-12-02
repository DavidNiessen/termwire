// SPDX-License-Identifier: GPL-3.0-or-later
/** Tab actions shared by keyboard shortcuts, the tab context menu and the command palette. */
import { toast } from 'sonner';

import { askConfirm } from '@/components/ask';
import { newId } from '@/lib/ipc';
import i18n from '@/lib/i18n';
import {
  isPinnedTab,
  PINNED_TABS,
  useApp,
  type Tab,
  type TerminalTab,
  type WorkspaceTab,
} from '@/stores/app';

import { confirmCloseEditors } from '../editor/lifecycle';

import { currentProfiles, newTabProfile, rememberProfile, visibleProfiles } from './profiles';
import { MAX_PANES, type Side } from '../workspaces/paneTree';
import { terminalRegistry } from './registry';

/** Tabs shown in the tab bar, in order (workspace panes are inside their workspace). */
export function visibleTabs(tabs: Tab[] = useApp.getState().tabs): Tab[] {
  return tabs.filter((t) => t.kind !== 'sftp' && !(t.kind === 'terminal' && t.workspace));
}

/** The terminal the user is looking at: the active tab, or the focused workspace pane. */
export function activeTerminal(): TerminalTab | null {
  const { tabs, activeTab } = useApp.getState();
  const tab = tabs.find((t) => t.id === activeTab);
  if (tab?.kind === 'terminal') return tab;
  if (tab?.kind === 'workspace') {
    const pane = tabs.find((t) => t.id === (tab.focused ?? tab.panes[0]));
    return pane?.kind === 'terminal' ? pane : null;
  }
  return null;
}

/** The working directory a local terminal tab last reported (OSC 7), if any. */
function localCwd(tab: TerminalTab | null): string | undefined {
  if (tab?.protocol !== 'local') return undefined;
  return terminalRegistry.get(tab.id)?.cwd() ?? tab.cwd;
}

/**
 * Opens a local terminal tab with terminal profile `profileId` (default: the profile New tab
 * opens, see `newTabProfile`), in the directory of the current local tab if there is one.
 */
export function openLocalTerminal(cwd?: string, profileId?: string): void {
  useApp.getState().openTab(localTerminalTab(cwd, profileId));
}

/** A new local terminal tab (not opened yet): `profileId`, or the profile new tabs use. */
export function localTerminalTab(cwd?: string, profileId?: string): TerminalTab {
  const doc = currentProfiles();
  const profile = profileId ? doc.profiles.find((p) => p.id === profileId) : newTabProfile(doc);
  if (profile) rememberProfile(profile.id);
  return {
    id: newId(),
    kind: 'terminal',
    title: profile?.name.trim() ? profile.name : 'Local',
    hostId: null,
    protocol: 'local',
    sessionId: null,
    status: 'connecting',
    unread: false,
    cwd: cwd ?? localCwd(activeTerminal()),
    profileId: profile?.id ?? profileId,
  };
}

/** Opens the `n`-th (1-based) profile of the new-tab menu. */
export function openProfileAt(n: number): void {
  const profile = visibleProfiles(currentProfiles())[n - 1];
  if (profile) openLocalTerminal(undefined, profile.id);
}

/**
 * "New tab": a local terminal where this device has one (like any terminal app), otherwise
 * the connection picker.
 */
export function newTab(localTerminal: boolean): void {
  if (localTerminal) openLocalTerminal();
  else useApp.getState().setNewTabOpen(true);
}

/** Opens another connection like terminal tab `id` next to it. */
export function duplicate(id: string): void {
  const s = useApp.getState();
  const tab = s.tabs.find((t) => t.id === id);
  if (tab?.kind !== 'terminal') return;
  s.duplicateTab(id, newId(), localCwd(tab));
}

/** Smallest pane a split may leave, in CSS pixels. */
export const MIN_PANE = { width: 160, height: 90 };

/**
 * Splits `id` (a terminal tab, a pane, or a split tab's focused pane) and opens another
 * connection like it on `side`: the same host, or a local shell with the same profile in the
 * same directory. Says so instead if the pane is too small or the tab is full.
 */
export function splitPane(id: string, side: Side = 'right'): void {
  const s = useApp.getState();
  const tab = s.tabs.find((t) => t.id === id);
  const source =
    tab?.kind === 'workspace' ? s.tabs.find((t) => t.id === (tab.focused ?? tab.panes[0])) : tab;
  if (source?.kind !== 'terminal') return;
  const ws = s.tabs.find((t) => t.id === source.workspace);
  if (ws?.kind === 'workspace' && ws.panes.length >= MAX_PANES) {
    toast.info(i18n.t('panes.full', { count: MAX_PANES }));
    return;
  }
  // Splitting a maximized pane splits the visible one; restore the split first.
  if (ws?.kind === 'workspace' && ws.zoomed) s.updateTab(ws.id, { zoomed: null });
  const slot = document.querySelector(`[data-terminal-slot="${CSS.escape(source.id)}"]`);
  const rect = slot?.getBoundingClientRect();
  const across = side === 'left' || side === 'right';
  if (
    rect &&
    rect.width > 0 &&
    (across ? rect.width / 2 < MIN_PANE.width : rect.height / 2 < MIN_PANE.height)
  ) {
    toast.info(i18n.t('panes.noRoom'));
    return;
  }
  s.splitPane(source.id, side, newId(), newId(), localCwd(source));
}

/** The split tab that is active and has more than one pane, if any. */
export function activeSplit(): WorkspaceTab | null {
  const { tabs, activeTab } = useApp.getState();
  const tab = tabs.find((t) => t.id === activeTab);
  return tab?.kind === 'workspace' && tab.panes.length > 1 ? tab : null;
}

/** Takes a pane out of its split into a tab of its own, right after the split. */
export function moveToNewTab(wsId: string, paneId: string): void {
  const s = useApp.getState();
  const visible = visibleTabs(s.tabs);
  const after = visible[visible.findIndex((t) => t.id === wsId) + 1];
  s.detachPane(wsId, paneId, after?.id ?? null);
}

/** Whether a command is running in tab `id` (or in one of its panes). */
export function isBusy(id: string): boolean {
  const { tabs } = useApp.getState();
  const tab = tabs.find((t) => t.id === id);
  const ids = tab?.kind === 'workspace' ? tab.panes : [id];
  return ids.some((p) => {
    const t = tabs.find((x) => x.id === p);
    return t?.kind === 'terminal' && t.activity === 'running';
  });
}

function confirmClose(message: string): Promise<boolean> {
  return askConfirm({
    title: i18n.t('tabs.confirmCloseTitle'),
    description: message,
    confirm: i18n.t('common.close'),
    danger: true,
  });
}

/**
 * Closes tab `id`, or only pane `paneId` of a workspace. Asks first when a command is
 * running there, so a stray Ctrl+W does not end a long job, and about unsaved files of an
 * editor tab.
 */
export function requestClose(id: string, paneId?: string): void {
  const target = paneId ?? id;
  const close = () => {
    const s = useApp.getState();
    if (paneId) s.closePane(id, paneId);
    else s.closeTab(id);
  };
  const tab = useApp.getState().tabs.find((t) => t.id === id);
  if (tab?.kind === 'editor' && !paneId) {
    const panel = tab.panel?.terminal;
    void confirmCloseEditors([id])
      .then((ok) =>
        // A command running in its terminal panel is asked about as in any terminal tab.
        ok && panel && isBusy(panel) ? confirmClose(i18n.t('tabs.confirmClose')) : ok,
      )
      .then((ok) => {
        if (ok) close();
      });
    return;
  }
  if (!isBusy(target)) {
    close();
    return;
  }
  void confirmClose(i18n.t('tabs.confirmClose')).then((ok) => {
    if (ok) close();
  });
}

/** Closes the session tabs `ids`, asking once about unsaved files of editor tabs among them. */
async function closeMany(ids: string[]): Promise<void> {
  const s = useApp.getState();
  const editors = ids.filter((id) => s.tabs.find((t) => t.id === id)?.kind === 'editor');
  if (!(await confirmCloseEditors(editors))) return;
  for (const id of ids) useApp.getState().closeTab(id);
}

/** Closes every session tab except `id`. */
export function closeOthers(id: string): void {
  const ids = visibleTabs()
    .filter((t) => t.id !== id)
    .map((t) => t.id);
  void closeMany(ids).then(() => useApp.getState().activate(id));
}

/** Closes the session tabs to the right of `id`. */
export function closeToRight(id: string): void {
  const visible = visibleTabs();
  const i = visible.findIndex((t) => t.id === id);
  if (i >= 0) void closeMany(visible.slice(i + 1).map((t) => t.id));
}

/** The tab that tab-level actions (close, rename, duplicate) apply to. */
export function currentTabId(): string | null {
  const { activeTab } = useApp.getState();
  return isPinnedTab(activeTab) ? null : activeTab;
}

/** Activates the tab `delta` steps away in the tab bar (the pinned tabs included), wrapping. */
export function cycleTab(delta: number): void {
  const s = useApp.getState();
  const ids = [...PINNED_TABS, ...visibleTabs(s.tabs).map((t) => t.id)];
  const i = ids.indexOf(s.activeTab);
  const next = ids[(i + delta + ids.length * 2) % ids.length];
  if (next) s.activate(next);
}

/** Activates the n-th tab (1-based; 9 is always the last tab, as in browsers). */
export function goToTab(n: number): void {
  const s = useApp.getState();
  const ids = [...PINNED_TABS, ...visibleTabs(s.tabs).map((t) => t.id)];
  const target = n === 9 ? ids[ids.length - 1] : ids[n - 1];
  if (target) s.activate(target);
}

/** Moves the active session tab one place left or right. */
export function moveActive(delta: -1 | 1): void {
  const s = useApp.getState();
  const visible = visibleTabs(s.tabs);
  const i = visible.findIndex((t) => t.id === s.activeTab);
  const target = visible[i + delta];
  const self = visible[i];
  if (!self || !target) return;
  s.moveTab(s.tabs.indexOf(self), s.tabs.indexOf(target));
}
