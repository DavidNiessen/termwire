// SPDX-License-Identifier: GPL-3.0-or-later
/** Tab actions shared by keyboard shortcuts, the tab context menu and the command palette. */
import { toast } from 'sonner';

import { askConfirm } from '@/components/ask';
import { newId } from '@/lib/ipc';
import i18n from '@/lib/i18n';
import {
  cloneTerminal,
  isHiddenPane,
  isPaneTab,
  isPinnedTab,
  PINNED_TABS,
  useApp,
  type PaneTab,
  type Tab,
  type TerminalTab,
  type WorkspaceTab,
} from '@/stores/app';

import { confirmCloseEditors, unsavedIn } from '../editor/lifecycle';
import { editorPane, parentPath } from '../editor/open';
import { discardPane, showDoc, useEditor } from '../editor/store';
import { terminalTabAt } from '../files/actions';
import { toFsSource } from '../sftp/actions';
import {
  dirOn,
  explorerTab,
  LOCAL,
  placeName,
  splitPlace,
  useShownDirs,
  type PaneSource,
} from '../sftp/store';

import { terminalCwd } from './cwdStore';
import { currentProfiles, newTabProfile, rememberProfile, visibleProfiles } from './profiles';
import { focusPaneSoon } from '../workspaces/paneFocus';
import { closedKeys, offerUndo } from '../workspaces/reopen';
import { MAX_PANES, type Side } from '../workspaces/paneTree';
import { terminalRegistry } from './registry';

/** Tabs shown in the tab bar, in order (workspace panes are inside their workspace). */
export function visibleTabs(tabs: Tab[] = useApp.getState().tabs): Tab[] {
  return tabs.filter((t) => !isHiddenPane(t));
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
 * What a split adds next to a pane: one of the same kind (an editor showing the same file), a
 * terminal or a file explorer.
 */
export type SplitWith = 'same' | 'terminal' | 'explorer';

/**
 * The place a terminal's files are on, at its working directory: this device for a local
 * shell, the saved host for SSH, the container for a container's shell; otherwise (quick
 * connections, serial…) this device's home.
 */
function terminalPlace(tab: TerminalTab): PaneSource {
  const path = terminalCwd(tab, undefined, () => terminalRegistry.get(tab.id)?.cwd() ?? null);
  if (tab.protocol === 'local') return { kind: 'local', path };
  if ((tab.protocol === 'ssh' || tab.protocol === 'mosh') && tab.hostId) {
    return { kind: 'remote', hostId: tab.hostId, path };
  }
  if (tab.protocol === 'container' && tab.container) {
    const { place, container } = tab.container;
    return { kind: 'container', place, container, path };
  }
  return LOCAL;
}

/** A terminal in the folder a file explorer shows: a local shell, or SSH to the host. */
function terminalIn(place: PaneSource, dir: string | null): TerminalTab | null {
  if (place.kind === 'local') return localTerminalTab(dir ?? undefined);
  const at = terminalTabAt(toFsSource(place), dir ?? '/');
  if (!at) return null;
  // Named after the host, like a terminal opened from the vault.
  const tab: TerminalTab = { ...at, title: placeName(place) };
  // The folder is not known (yet): the host's home folder.
  if (!dir) delete tab.initialInput;
  return tab;
}

/** The folder an editor pane works in: its root, else the folder of the file it shows. */
function editorFolder(id: string): PaneSource {
  const { panes, docs } = useEditor.getState();
  const p = panes[id];
  const ref = p?.root ?? (p?.active ? docs[p.active]?.ref : null);
  const dir = p?.root ? p.root.path : ref ? parentPath(ref.path) : null;
  if (!ref || ref.source.type === 'local') return { kind: 'local', path: dir };
  if (ref.source.type === 'remote') return { kind: 'remote', hostId: ref.source.hostId, path: dir };
  if (ref.source.type === 'container') {
    const { place, container } = ref.source;
    return { kind: 'container', place, container, path: dir };
  }
  return LOCAL;
}

/** The new pane a split of `source` adds (see {@link SplitWith}). */
export function paneFor(source: PaneTab, kind: SplitWith = 'same'): PaneTab | null {
  if (source.kind === 'editor') {
    if (kind === 'same') {
      // The same file again, in a pane of its own.
      const p = useEditor.getState().panes[source.id];
      const pane = editorPane(p?.root ?? source.root, source.title);
      if (p?.active) showDoc(pane.id, p.active, false);
      return pane;
    }
    const place = editorFolder(source.id);
    return kind === 'explorer' ? explorerTab(place) : terminalIn(place, place.path);
  }
  const as = kind === 'same' ? source.kind : kind === 'terminal' ? 'terminal' : 'explorer';
  if (source.kind === 'terminal') {
    return as === 'terminal'
      ? cloneTerminal(source, newId(), localCwd(source))
      : explorerTab(terminalPlace(source));
  }
  return as === 'explorer'
    ? explorerTab(splitPlace(source.place))
    : terminalIn(source.place, dirOn(source.place, useShownDirs.getState().dirs[source.id]));
}

/**
 * Splits `id` (a terminal or file explorer tab, a pane, or a split tab's focused pane) and
 * opens a new pane on `side`. By default one like it: another connection to the same host or
 * a local shell with the same profile in the same directory, or a file explorer (this device
 * beside a host, else the same place). `kind` asks for a terminal in the folder a file
 * explorer shows, or a file explorer at a terminal's working directory instead. Says so
 * instead if the pane is too small or the tab is full.
 */
export function splitPane(id: string, side: Side = 'right', kind: SplitWith = 'same'): void {
  const s = useApp.getState();
  const tab = s.tabs.find((t) => t.id === id);
  const source =
    tab?.kind === 'workspace' ? s.tabs.find((t) => t.id === (tab.focused ?? tab.panes[0])) : tab;
  if (!isPaneTab(source)) return;
  const ws = s.tabs.find((t) => t.id === source.workspace);
  if (ws?.kind === 'workspace' && ws.panes.length >= MAX_PANES) {
    toast.info(i18n.t('panes.full', { count: MAX_PANES }));
    return;
  }
  // Splitting a maximized pane splits the visible one; restore the split first.
  if (ws?.kind === 'workspace' && ws.zoomed) s.updateTab(ws.id, { zoomed: null });
  const attr =
    source.kind === 'terminal'
      ? 'data-terminal-slot'
      : source.kind === 'editor'
        ? 'data-editor-pane'
        : 'data-explorer-pane';
  const slot = document.querySelector(`[${attr}="${CSS.escape(source.id)}"]`);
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
  const pane = paneFor(source, kind);
  if (!pane) return;
  if (!s.splitPane(source.id, side, pane, newId())) {
    if (pane.kind === 'editor') discardPane(pane.id);
    return;
  }
  // The new pane gets the keyboard, also after a menu returned it to its trigger (unless a pane
  // key moved on meanwhile).
  focusPaneSoon(pane.id, 50);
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
 * running there, so a stray Ctrl+W does not end a long job, and about unsaved files of
 * editors there. Offers to undo it for a moment.
 */
export function requestClose(id: string, paneId?: string): void {
  const target = paneId ?? id;
  const close = () => {
    const s = useApp.getState();
    const before = closedKeys();
    if (paneId) s.closePane(id, paneId);
    else s.closeTab(id);
    offerUndo(before);
  };
  const unsaved = unsavedIn([target]).length > 0;
  if (!unsaved && !isBusy(target)) {
    close();
    return;
  }
  void (unsaved ? confirmCloseEditors([target]) : Promise.resolve(true))
    .then((ok) => (ok && isBusy(target) ? confirmClose(i18n.t('tabs.confirmClose')) : ok))
    .then((ok) => {
      if (ok) close();
    });
}

/**
 * Closes the session tabs `ids`, asking once about unsaved files of editors among them, and
 * offers to undo it for a moment.
 */
async function closeMany(ids: string[]): Promise<void> {
  if (!(await confirmCloseEditors(ids))) return;
  const before = closedKeys();
  for (const id of ids) useApp.getState().closeTab(id);
  offerUndo(before);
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
