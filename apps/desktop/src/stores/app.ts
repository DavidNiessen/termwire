// SPDX-License-Identifier: GPL-3.0-or-later
/** UI state: tabs, navigation, selection, panels. Data lives in the Rust core, not here. */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import {
  closePaneTabs,
  detachPaneTabs,
  dropTabs,
  placeTab,
  splitTabs,
  withLayout,
} from '@/features/workspaces/paneOps';
import {
  neighbour,
  resizePane,
  type Direction,
  type DropZone,
  type PaneNode,
  type Side,
} from '@/features/workspaces/paneTree';
import type { PlacedContainer } from '@/features/containers/model';
import type { PaneSource } from '@/features/sftp/store';
import type { ContainerAction, FsSource } from '@/lib/ipc';
import type { SortBy } from '@/features/logs/filter';
import { uiStorage } from '@/lib/windowKind';

export type VaultSection =
  | 'hosts'
  | 'keychain'
  | 'forwarding'
  | 'snippets'
  | 'runbooks'
  | 'knownHosts'
  | 'logs'
  | 'settings';

export type SessionStatus = 'connecting' | 'connected' | 'disconnected' | 'error';

export interface TerminalTab {
  id: string;
  kind: 'terminal';
  title: string;
  hostId: string | null;
  protocol: 'ssh' | 'mosh' | 'telnet' | 'local' | 'serial' | 'container';
  /** Core session id once connected. */
  sessionId: string | null;
  status: SessionStatus;
  /** Unread output since the tab was last focused. */
  unread: boolean;
  quick?: { host: string; port: number | null; username: string | null } | undefined;
  /** Text sent once after the session connects (e.g. a snippet). */
  initialInput?: string | undefined;
  serial?:
    | {
        path: string;
        baudRate: number;
        dataBits: number;
        stopBits: number;
        parity: string;
        flowControl: string;
      }
    | undefined;
  /** Workspace the terminal belongs to, if any. */
  workspace?: string | undefined;
  /** Working directory to start a local shell in (e.g. inherited from another tab). */
  cwd?: string | undefined;
  /** Terminal profile of a local shell (missing: the default profile). */
  profileId?: string | undefined;
  /**
   * The saved output of the session this tab was restored from (its id, see `savedLog.ts`):
   * shown above the new session.
   */
  log?: string | undefined;
  /**
   * A container tab: the Docker or Podman container or Kubernetes pod (on this device or a
   * saved host) and what it shows, a shell or its logs.
   */
  container?: (PlacedContainer & { action: ContainerAction }) | undefined;
  /** Program a local terminal runs instead of the shell (`termwire -e …`). */
  command?: { program: string; args: string[] } | undefined;
  /** The user renamed the tab: it keeps its name whatever the "Tab title" setting says. */
  customTitle?: boolean | undefined;
  /** The title the shell or program set last (OSC 0/2), shown with the "Shell title" setting. */
  shellTitle?: string | undefined;
  /** The command line running (shell integration), for the "Running program" tab title. */
  running?: string | undefined;
  /**
   * What happened in the tab while you were elsewhere: a command is running, one finished or
   * failed, or the bell rang. Cleared (except `running`) when the tab is activated.
   */
  activity?: 'running' | 'done' | 'failed' | 'bell' | undefined;
}

/**
 * A file explorer showing a place (this device or a saved host over SFTP) at a folder: a tab
 * of its own, or a pane of a split tab like a terminal.
 */
export interface ExplorerTab {
  id: string;
  kind: 'explorer';
  title: string;
  place: PaneSource;
  /** The split tab the explorer is a pane of, if any. */
  workspace?: string | undefined;
  /** The user renamed the tab: it no longer follows the folder shown. */
  customTitle?: boolean | undefined;
}

/** What a split tab's panes are: terminals, file explorers and editors. */
export type PaneTab = TerminalTab | ExplorerTab | EditorTab;

/** Whether `tab` can be a pane of a split (a terminal, a file explorer or an editor). */
export function isPaneTab(tab: Tab | undefined | null): tab is PaneTab {
  return tab?.kind === 'terminal' || tab?.kind === 'explorer' || tab?.kind === 'editor';
}

/** Whether `tab` is shown inside another tab rather than in the tab bar: a pane of a split. */
export function isHiddenPane(tab: Tab): boolean {
  return isPaneTab(tab) && Boolean(tab.workspace);
}

/** A split tab: terminals, file explorers and editors arranged in a pane tree. */
export interface WorkspaceTab {
  id: string;
  kind: 'workspace';
  title: string;
  /** How the panes are arranged. */
  layout: PaneNode;
  /** The pane ids of `layout` in reading order (kept in sync with it). */
  panes: string[];
  /** A pane shown alone, filling the tab, until it is restored. */
  zoomed: string | null;
  broadcast: boolean;
  focused: string | null;
  /** The user renamed the tab: it no longer follows the focused pane's title. */
  customTitle?: boolean | undefined;
}

export interface LogTab {
  id: string;
  kind: 'log';
  title: string;
  logId: string;
  /** Text to find in the log when it opens (a match of the Logs view's search). */
  search?: string;
}

/** A file or folder on this device, a saved host or a terminal session's SFTP channel. */
export interface FileRef {
  source: FsSource;
  path: string;
}

/**
 * An editor pane: open files, shown one at a time, in a folder (`root`) or on their own. A tab
 * of its own, or a pane of a split tab like a terminal. Its documents live in the editor store.
 */
export interface EditorTab {
  id: string;
  kind: 'editor';
  title: string;
  /** The folder the editor works in; `null` for files opened on their own. */
  root: FileRef | null;
  /** The split tab the editor is a pane of, if any. */
  workspace?: string | undefined;
  /** The user renamed the tab: it no longer follows the file shown. */
  customTitle?: boolean | undefined;
}

export type Tab = TerminalTab | ExplorerTab | WorkspaceTab | LogTab | EditorTab;

/** Where the appearance preferences of before themes are kept for features/appearance. */
export const LEGACY_KEY = 'termwire:ui-legacy';

/** What version 2 stored about the look of the app (see `migrate`). */
const THEME_KEYS = ['theme', 'preset', 'animatedBackground', 'dimInactivePanes'];

export const VAULT_TAB = 'vault';

/** The pinned tabs left of the session tabs, in order. */
export const PINNED_TABS = [VAULT_TAB] as const;

/** Whether `id` is one of the pinned tabs (the Vault). */
export function isPinnedTab(id: string): boolean {
  return (PINNED_TABS as readonly string[]).includes(id);
}

/** A closed editor and the files it showed (filled in by the editor as it lets go of them). */
export type ClosedEditor = EditorTab & {
  files?: FileRef[] | undefined;
  active?: number | undefined;
};

/** A closed tab or pane that "Reopen closed tab" can bring back. */
export type ClosedTab = TerminalTab | ExplorerTab | ClosedEditor;

/** Closed tabs and panes remembered for "Reopen closed tab". */
const MAX_CLOSED = 20;

/** Whether `patch` changes any field of `tab`. */
function changes(tab: Tab, patch: Partial<Tab>): boolean {
  const current = tab as unknown as Record<string, unknown>;
  return Object.entries(patch).some(([k, v]) => !Object.is(current[k], v));
}

/** Opens the files of a reopened editor (`id`); set by the editor (see `setEditorReopener`). */
let reopenEditor: ((id: string, closed: ClosedEditor) => void) | null = null;

/** Lets the editor open the files of editor tabs that "Reopen closed tab" brings back. */
export function setEditorReopener(fn: (id: string, closed: ClosedEditor) => void): void {
  reopenEditor = fn;
}

/**
 * A fresh, unconnected copy of a terminal tab (for duplicate, split and reopen): the same
 * session configuration (host, protocol, profile…), none of the live state.
 */
export function cloneTerminal(tab: TerminalTab, id: string, cwd?: string): TerminalTab {
  const config: Partial<TerminalTab> = { ...tab };
  delete config.initialInput;
  delete config.activity;
  delete config.workspace;
  delete config.shellTitle;
  delete config.running;
  return {
    ...(config as TerminalTab),
    id,
    sessionId: null,
    status: 'connecting',
    unread: false,
    cwd: cwd ?? tab.cwd,
  };
}

interface AppState {
  section: VaultSection;
  selected: { kind: 'host' | 'group'; id: string } | null;
  currentGroup: string | null;
  hostView: 'grid' | 'list';
  /** How the Logs view sorts the logs. */
  logsSortBy: SortBy;
  tagFilter: string[];
  tabs: Tab[];
  activeTab: string;
  paletteOpen: boolean;
  sidePanelOpen: boolean;
  /** The Vault tab's left navigation is collapsed to its icon rail (desktop). */
  navCollapsed: boolean;
  newTabOpen: boolean;
  /** Recently closed terminal and file explorer tabs, newest last. */
  closedTabs: ClosedTab[];
  /** Tab whose title is being edited in the tab bar. */
  renaming: string | null;

  setSection: (s: VaultSection) => void;
  select: (s: AppState['selected']) => void;
  setCurrentGroup: (g: string | null) => void;
  setHostView: (v: 'grid' | 'list') => void;
  setLogsSortBy: (v: SortBy) => void;
  setTagFilter: (t: string[]) => void;
  openTab: (tab: Tab) => void;
  updateTab: (id: string, patch: Partial<Tab>) => void;
  closeTab: (id: string) => void;
  /** Closes every session tab except `id`. */
  closeOthers: (id: string) => void;
  /** Closes the session tabs to the right of `id`. */
  closeToRight: (id: string) => void;
  /** Reopens the most recently closed tab. Returns `false` if there is none. */
  reopenClosed: () => boolean;
  /** Opens a new connection like terminal tab `id`, right next to it. */
  duplicateTab: (id: string, newId: string, cwd?: string) => void;
  /** Renames a tab (an empty title gives control back to the remote program). */
  renameTab: (id: string, title: string) => void;
  /**
   * Splits `id` (a terminal or file explorer tab, a pane, or a split tab's focused pane) and
   * puts `pane` (a new terminal or file explorer) on `side` of it; a plain tab becomes a split
   * tab `wsId`. Returns the new pane's id.
   */
  splitPane: (id: string, side: Side, pane: PaneTab, wsId: string) => string | null;
  /** Closes one pane of a split; a split left with one pane turns back into a tab. */
  closePane: (wsId: string, paneId: string) => void;
  /** Focuses the next / previous pane of a split (in reading order). */
  cyclePane: (wsId: string, delta: number) => void;
  /** Focuses pane `paneId` of split `wsId`. */
  focusPane: (wsId: string, paneId: string) => void;
  /** Focuses the pane next to the focused one in `dir`. Returns `false` if there is none. */
  focusDirection: (wsId: string, dir: Direction) => boolean;
  /** Moves the nearest divider of the focused pane (`amount`: a fraction of its split). */
  resizeFocused: (wsId: string, dir: Direction, amount: number, min?: number) => void;
  /** Replaces the layout of split `wsId` (e.g. after dragging a divider). */
  setLayout: (wsId: string, layout: PaneNode) => void;
  /** Shows pane `paneId` (default: the focused one) alone, or restores the split. */
  toggleZoom: (wsId: string, paneId?: string) => void;
  /** Drops tab or pane `source` on `zone` of pane `paneId` in tab `tabId` (see `dropTabs`). */
  dropOnPane: (source: string, tabId: string, paneId: string, zone: DropZone, wsId: string) => void;
  /** Takes a pane out of its split into a tab of its own, before tab `beforeId` (or last). */
  detachPane: (wsId: string, paneId: string, beforeId: string | null) => void;
  /** Moves tab `id` to just before tab `beforeId` (or to the end). */
  placeTab: (id: string, beforeId: string | null) => void;
  setRenaming: (id: string | null) => void;
  activate: (id: string) => void;
  moveTab: (from: number, to: number) => void;
  setPaletteOpen: (o: boolean) => void;
  setSidePanelOpen: (o: boolean) => void;
  setNavCollapsed: (collapsed: boolean) => void;
  setNewTabOpen: (o: boolean) => void;
}

export const useApp = create<AppState>()(
  persist(
    (set, get) => ({
      section: 'hosts',
      selected: null,
      currentGroup: null,
      hostView: 'grid',
      logsSortBy: 'newest',
      tagFilter: [],
      tabs: [],
      activeTab: VAULT_TAB,
      paletteOpen: false,
      sidePanelOpen: false,
      navCollapsed: false,
      newTabOpen: false,
      closedTabs: [],
      renaming: null,

      setSection: (section) => set({ section, selected: null, activeTab: VAULT_TAB }),
      select: (selected) => set({ selected }),
      setCurrentGroup: (currentGroup) => set({ currentGroup, selected: null }),
      setHostView: (hostView) => set({ hostView }),
      setLogsSortBy: (logsSortBy) => set({ logsSortBy }),
      setTagFilter: (tagFilter) => set({ tagFilter }),
      openTab: (tab) =>
        set((s) => ({
          tabs: s.tabs.some((t) => t.id === tab.id) ? s.tabs : [...s.tabs, tab],
          activeTab: tab.id,
          newTabOpen: false,
        })),
      updateTab: (id, patch) =>
        set((s) => {
          const tab = s.tabs.find((t) => t.id === id);
          // Nothing changes: the same state, so nothing that reads the tabs renders again
          // (terminal output marks a background tab unread with every batch).
          if (!tab || !changes(tab, patch)) return s;
          return { tabs: s.tabs.map((t) => (t === tab ? ({ ...t, ...patch } as Tab) : t)) };
        }),
      closeTab: (id) => {
        const { tabs, activeTab } = get();
        const idx = tabs.findIndex((t) => t.id === id);
        const closing = tabs[idx];
        if (!closing) return;
        // A workspace takes its panes with it.
        const gone = new Set([id, ...(closing.kind === 'workspace' ? closing.panes : [])]);
        const next = tabs.filter((t) => !gone.has(t.id));
        let active = activeTab;
        if (gone.has(activeTab)) {
          const visible = next.filter((t) => !isHiddenPane(t));
          const before = tabs.slice(0, idx).filter((t) => !isHiddenPane(t) && !gone.has(t.id));
          active = before[before.length - 1]?.id ?? visible[0]?.id ?? VAULT_TAB;
        }
        const remembered =
          isPaneTab(closing) && !closing.workspace
            ? [...get().closedTabs, closing].slice(-MAX_CLOSED)
            : get().closedTabs;
        set({ tabs: next, activeTab: active, closedTabs: remembered });
      },
      closeOthers: (id) => {
        for (const t of get().tabs) {
          if (t.id !== id && !isHiddenPane(t)) get().closeTab(t.id);
        }
        get().activate(id);
      },
      closeToRight: (id) => {
        const visible = get().tabs.filter((t) => !isHiddenPane(t));
        const i = visible.findIndex((t) => t.id === id);
        if (i < 0) return;
        for (const t of visible.slice(i + 1)) get().closeTab(t.id);
      },
      reopenClosed: () => {
        const closed = [...get().closedTabs];
        const last = closed.pop();
        if (!last) return false;
        const id = crypto.randomUUID();
        let tab: Tab;
        if (last.kind === 'editor') {
          const editor: Partial<ClosedEditor> = { ...last };
          delete editor.files;
          delete editor.active;
          tab = { ...(editor as EditorTab), id, workspace: undefined };
        } else if (last.kind === 'explorer') {
          tab = { ...last, id, workspace: undefined };
        } else {
          tab = cloneTerminal(last, id);
        }
        set((s) => ({ closedTabs: closed, tabs: [...s.tabs, tab], activeTab: tab.id }));
        if (last.kind === 'editor') reopenEditor?.(id, last);
        return true;
      },
      duplicateTab: (id, newId, cwd) => {
        const { tabs } = get();
        const i = tabs.findIndex((t) => t.id === id);
        const tab = tabs[i];
        if (tab?.kind !== 'terminal') return;
        const copy = cloneTerminal({ ...tab, workspace: undefined }, newId, cwd);
        const next = [...tabs];
        next.splice(i + 1, 0, copy);
        set({ tabs: next, activeTab: newId });
      },
      renameTab: (id, title) =>
        set((s) => ({
          renaming: null,
          tabs: s.tabs.map((t) => {
            if (t.id !== id) return t;
            const trimmed = title.trim();
            if (!isPaneTab(t) && t.kind !== 'workspace') {
              return trimmed ? { ...t, title: trimmed } : t;
            }
            return trimmed
              ? { ...t, title: trimmed, customTitle: true }
              : { ...t, customTitle: false };
          }),
        })),
      setRenaming: (renaming) => set({ renaming }),
      splitPane: (id, side, pane, wsId) => {
        const next = splitTabs(get(), id, side, pane, wsId);
        if (!next) return null;
        set(next);
        return pane.id;
      },
      closePane: (wsId, paneId) => {
        const s = get();
        const ws = s.tabs.find((t) => t.id === wsId);
        if (ws?.kind !== 'workspace' || !ws.panes.includes(paneId)) return;
        const closing = s.tabs.find((t) => t.id === paneId);
        const closedTabs = isPaneTab(closing)
          ? [...s.closedTabs, { ...closing, workspace: undefined }].slice(-MAX_CLOSED)
          : s.closedTabs;
        const next = closePaneTabs(s, wsId, paneId);
        if (next) {
          set({ ...next, closedTabs });
        } else {
          // The last pane: the tab goes with it.
          set({ closedTabs });
          get().closeTab(wsId);
        }
      },
      cyclePane: (wsId, delta) => {
        const ws = get().tabs.find((t) => t.id === wsId);
        if (ws?.kind !== 'workspace' || ws.panes.length === 0) return;
        const i = ws.panes.indexOf(ws.focused ?? ws.panes[0] ?? '');
        const next = ws.panes[(i + delta + ws.panes.length) % ws.panes.length] ?? null;
        // A maximized split shows the next pane maximized.
        get().updateTab(wsId, { focused: next, zoomed: ws.zoomed ? next : null });
      },
      focusPane: (wsId, paneId) => {
        const ws = get().tabs.find((t) => t.id === wsId);
        if (ws?.kind !== 'workspace' || !ws.panes.includes(paneId) || ws.focused === paneId) {
          return;
        }
        get().updateTab(wsId, { focused: paneId });
      },
      focusDirection: (wsId, dir) => {
        const ws = get().tabs.find((t) => t.id === wsId);
        if (ws?.kind !== 'workspace' || !ws.focused) return false;
        const next = neighbour(ws.layout, ws.focused, dir);
        if (!next) return false;
        // Moving out of a maximized pane restores the split, as in other terminals.
        get().updateTab(wsId, { focused: next, zoomed: null });
        return true;
      },
      resizeFocused: (wsId, dir, amount, min) => {
        const ws = get().tabs.find((t) => t.id === wsId);
        if (ws?.kind !== 'workspace' || !ws.focused || ws.zoomed) return;
        get().setLayout(wsId, resizePane(ws.layout, ws.focused, dir, amount, min));
      },
      setLayout: (wsId, layout) =>
        set((s) => ({
          tabs: s.tabs.map((t) =>
            t.id === wsId && t.kind === 'workspace' ? withLayout(t, layout) : t,
          ),
        })),
      toggleZoom: (wsId, paneId) => {
        const ws = get().tabs.find((t) => t.id === wsId);
        if (ws?.kind !== 'workspace') return;
        const pane = paneId ?? ws.focused;
        if (!pane || !ws.panes.includes(pane)) return;
        get().updateTab(wsId, { zoomed: ws.zoomed === pane ? null : pane, focused: pane });
      },
      dropOnPane: (source, tabId, paneId, zone, wsId) => {
        const next = dropTabs(get(), source, tabId, paneId, zone, wsId);
        if (next) set(next);
      },
      detachPane: (wsId, paneId, beforeId) => {
        const next = detachPaneTabs(get(), wsId, paneId, beforeId);
        if (next) set(next);
      },
      placeTab: (id, beforeId) => set((s) => ({ tabs: placeTab(s.tabs, id, beforeId) })),
      activate: (activeTab) =>
        set((s) => {
          const ws = s.tabs.find((t) => t.id === activeTab && t.kind === 'workspace');
          const seen = new Set([activeTab, ...(ws?.kind === 'workspace' ? ws.panes : [])]);
          return {
            activeTab,
            tabs: s.tabs.map((t) =>
              seen.has(t.id) && t.kind === 'terminal'
                ? {
                    ...t,
                    unread: false,
                    activity: t.activity === 'running' ? 'running' : undefined,
                  }
                : t,
            ),
          };
        }),
      moveTab: (from, to) =>
        set((s) => {
          const tabs = [...s.tabs];
          const [moved] = tabs.splice(from, 1);
          if (moved) tabs.splice(to, 0, moved);
          return { tabs };
        }),
      setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
      setSidePanelOpen: (sidePanelOpen) => set({ sidePanelOpen }),
      setNavCollapsed: (navCollapsed) => set({ navCollapsed }),
      setNewTabOpen: (newTabOpen) => set({ newTabOpen }),
    }),
    {
      name: 'termwire:ui',
      storage: uiStorage<Pick<AppState, 'hostView' | 'logsSortBy' | 'section' | 'navCollapsed'>>(),
      version: 3,
      // Version 1 stored a free accent colour, version 2 a colour preset, the app theme, the
      // animated background and pane dimming: themes replaced them (features/appearance), which
      // take them over (see `legacyPrefs`) under a key of their own.
      migrate: (persisted, version) => {
        const state = (persisted ?? {}) as Record<string, unknown>;
        const gone = ['accent', ...THEME_KEYS];
        if (version < 3 && typeof localStorage !== 'undefined') {
          const legacy = Object.fromEntries(
            THEME_KEYS.filter((k) => k in state).map((k) => [k, state[k]]),
          );
          if (Object.keys(legacy).length > 0 && !localStorage.getItem(LEGACY_KEY)) {
            localStorage.setItem(LEGACY_KEY, JSON.stringify({ state: legacy }));
          }
        }
        return Object.fromEntries(
          Object.entries(state).filter(([k]) => !gone.includes(k)),
        ) as unknown as AppState;
      },
      // Only persist harmless view preferences; never tabs/sessions.
      partialize: (s) => ({
        hostView: s.hostView,
        logsSortBy: s.logsSortBy,
        section: s.section,
        navCollapsed: s.navCollapsed,
      }),
    },
  ),
);

let clearing = false;
/** The tabs the last `clearTabs` took away. */
let cleared: ReadonlySet<string> = new Set();

/**
 * Empties the tab list because the vault locked or another one opened. Subscribers can tell
 * this from the user closing their tabs with `clearingTabs()` (it holds while they are called),
 * and the tabs' views as they unmount with `clearedTab`.
 */
export function clearTabs(): void {
  clearing = true;
  try {
    cleared = new Set(useApp.getState().tabs.map((t) => t.id));
    useApp.setState({ tabs: [], activeTab: VAULT_TAB, selected: null, closedTabs: [] });
  } finally {
    clearing = false;
  }
}

/** Whether the tab list is being emptied by `clearTabs` (not by the user). */
export function clearingTabs(): boolean {
  return clearing;
}

/**
 * Whether tab `id` went because the vault locked or another one opened (see `clearTabs`), not
 * because it was closed.
 */
export function clearedTab(id: string): boolean {
  return cleared.has(id);
}
