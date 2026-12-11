// SPDX-License-Identifier: GPL-3.0-or-later
/** UI state: tabs, navigation, selection, panels. Data lives in the Rust core, not here. */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import {
  closePaneTabs,
  detachPaneTabs,
  dropTabs,
  newWorkspace,
  placeAtSpot,
  placeTab,
  reopenPaneTabs,
  splitTabs,
  tabSpotOf,
  withLayout,
  type TabSpot,
} from '@/features/workspaces/paneOps';
import {
  leaves,
  neighbour,
  removeLeaf,
  renameLeaves,
  resizePane,
  spotOf,
  type Direction,
  type DropZone,
  type PaneNode,
  type PaneSpot,
  type Side,
} from '@/features/workspaces/paneTree';
import type { PlacedContainer } from '@/features/containers/model';
import type { PaneSource } from '@/features/sftp/store';
import { readResumeProgram, type ResumeProgram } from '@/features/terminal/resume';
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

/** The views of the terminal side panel. */
export type SidePanelView = 'snippets' | 'history' | 'themes' | 'ai' | 'ports';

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
  /**
   * The id of the `tw run` or agent request this terminal was opened for (see
   * `agent://run-terminal`): sent with the session's request once, then cleared.
   */
  control?: string | undefined;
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
  /**
   * A local terminal that runs in the session host (desktop): the host's id for it. A tab
   * opened with it attaches to that terminal instead of starting a shell; saved with the open
   * tabs so reopening attaches again (see `docs/guide/terminal.md`).
   */
  hosted?: string | undefined;
  /** Program a local terminal runs instead of the shell (`termwire -e …`). */
  command?: { program: string; args: string[] } | undefined;
  /**
   * The program running in the terminal that registered how to restore it (`OSC 7577`, told
   * by the core): saved with the open tabs, to run again when the tab is reopened.
   */
  resume?: ResumeProgram | null | undefined;
  /**
   * A reopened terminal: the program to run again once its shell is ready (see
   * `features/terminal/resume.ts`). Taken (and never tried again) when it is run or declined.
   */
  resumePending?: ResumeProgram | undefined;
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

/** A closed terminal, file explorer or editor, as it was when it closed. */
export type ClosedPane = TerminalTab | ExplorerTab | ClosedEditor;

/**
 * Something closed that "Reopen closed" brings back where it was: a tab of its own, a pane of a
 * split (into the split, beside its sibling) or a whole split tab (its panes and layout).
 */
export type ClosedItem =
  | { kind: 'tab'; tab: ClosedPane; spot: TabSpot }
  | {
      kind: 'pane';
      tab: ClosedPane;
      /** The split it was a pane of. */
      split: { id: string; title: string; customTitle?: boolean | undefined };
      spot: PaneSpot;
    }
  | { kind: 'split'; split: WorkspaceTab; panes: ClosedPane[]; spot: TabSpot };

/** Names a closed item in the list (the id of what closed). */
export function closedKey(item: ClosedItem): string {
  return item.kind === 'split' ? item.split.id : item.tab.id;
}

/** What a closed item was called. */
export function closedTitle(item: ClosedItem): string {
  return item.kind === 'split' ? item.split.title : item.tab.title;
}

/** Closed tabs, panes and splits remembered for "Reopen closed". */
export const MAX_CLOSED = 20;

/**
 * The ids reopened panes, tabs and splits have now, by the ids they had when they closed, so
 * that a pane closed beside one that was reopened since goes back next to it.
 */
const reopenedAs = new Map<string, string>();

/** Ids remembered in `reopenedAs` (the oldest are forgotten). */
const MAX_REOPENED = 500;

function noteReopened(from: string, to: string): void {
  reopenedAs.delete(from);
  reopenedAs.set(from, to);
  for (const old of reopenedAs.keys()) {
    if (reopenedAs.size <= MAX_REOPENED) break;
    reopenedAs.delete(old);
  }
}

/** The id that what had id `id` has now (it may have been closed and reopened more than once). */
function currentId(id: string): string {
  let cur = id;
  // (Bounded: each reopen adds one step.)
  for (let i = 0; i < MAX_REOPENED; i++) {
    const next = reopenedAs.get(cur);
    if (next === undefined) break;
    cur = next;
  }
  return cur;
}

/** `list` with `item` added as the newest, the oldest going past `MAX_CLOSED`. */
function remember(list: ClosedItem[], item: ClosedItem | null): ClosedItem[] {
  return item ? [...list, item].slice(-MAX_CLOSED) : list;
}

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
 * What to remember of a pane or tab as it closes: set by the app (see `watchClosed`), which
 * knows the folder a terminal or file explorer is in by then.
 */
let recordClosing: (tab: PaneTab) => PaneTab = (tab) => tab;

/** Lets the app fill in what a closing pane shows now (a shell's working directory…). */
export function setCloseRecorder(fn: (tab: PaneTab) => PaneTab): void {
  recordClosing = fn;
}

/** What to remember of pane or tab `tab` as it closes, outside any split. */
function recorded(tab: PaneTab): ClosedPane {
  return { ...recordClosing(tab), workspace: undefined };
}

/**
 * Remembers the files closed editor `id` showed (the editor fills them in as it lets go of
 * them). An editor that showed none is not worth reopening: it is forgotten.
 */
export function rememberEditorFiles(id: string, files: FileRef[], active: number): void {
  const list = useApp.getState().closedTabs;
  if (!list.some((c) => (c.kind === 'split' ? c.panes.some((p) => p.id === id) : c.tab.id === id)))
    return;
  const keep = files.length > 0;
  const fill = (p: ClosedPane): ClosedPane =>
    p.id === id && p.kind === 'editor' ? { ...p, files, active } : p;
  const next = list.flatMap((c): ClosedItem[] => {
    if (c.kind !== 'split') return c.tab.id !== id ? [c] : keep ? [{ ...c, tab: fill(c.tab) }] : [];
    if (!c.panes.some((p) => p.id === id)) return [c];
    if (keep) return [{ ...c, panes: c.panes.map(fill) }];
    const panes = c.panes.filter((p) => p.id !== id);
    const layout = removeLeaf(c.split.layout, id);
    return panes.length > 0 && layout ? [{ ...c, panes, split: withLayout(c.split, layout) }] : [];
  });
  useApp.setState({ closedTabs: next });
}

/**
 * A fresh, unconnected copy of a terminal tab (for duplicate, split and reopen): the same
 * session configuration (host, protocol, profile…), none of the live state (nor the background
 * terminal it shows), and no program to resume (only a reopened terminal runs its program
 * again, see `revived`).
 */
export function cloneTerminal(tab: TerminalTab, id: string, cwd?: string): TerminalTab {
  const config: Partial<TerminalTab> = { ...tab };
  delete config.initialInput;
  delete config.control;
  delete config.activity;
  delete config.workspace;
  delete config.shellTitle;
  delete config.running;
  delete config.resume;
  delete config.resumePending;
  // The copy starts a shell of its own: attaching to the background terminal would take it
  // away from its tab (and a closed tab's terminal ended with it).
  delete config.hosted;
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
  /** The view the terminal side panel shows. */
  sidePanelView: SidePanelView;
  /** The Vault tab's left navigation is collapsed to its icon rail (desktop). */
  navCollapsed: boolean;
  newTabOpen: boolean;
  /** Recently closed tabs, panes and splits, newest last (see `ClosedItem`). */
  closedTabs: ClosedItem[];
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
  /**
   * Reopens closed item `key` (default: the newest) where it was (see `ClosedItem`). Returns
   * `false` if there is none.
   */
  reopenClosed: (key?: string) => boolean;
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
  /** Opens the terminal side panel at a view. */
  showSidePanel: (view: SidePanelView) => void;
  setSidePanelView: (view: SidePanelView) => void;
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
      sidePanelView: 'snippets',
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
        const s = get();
        const closing = s.tabs.find((t) => t.id === id);
        if (!closing) return;
        const spot = tabSpotOf(s.tabs, id);
        let item: ClosedItem | null = null;
        if (closing.kind === 'workspace') {
          const panes = closing.panes.flatMap((p) => {
            const pane = s.tabs.find((t) => t.id === p);
            return isPaneTab(pane) ? [recorded(pane)] : [];
          });
          if (panes.length > 0) item = { kind: 'split', split: closing, panes, spot };
        } else if (isPaneTab(closing) && !closing.workspace) {
          item = { kind: 'tab', tab: recorded(closing), spot };
        }
        set({ ...withoutTab(s, id), closedTabs: remember(s.closedTabs, item) });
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
      reopenClosed: (key) => {
        const s = get();
        const at =
          key === undefined
            ? s.closedTabs.length - 1
            : s.closedTabs.findIndex((c) => closedKey(c) === key);
        const item = s.closedTabs[at];
        if (!item) return false;
        const closedTabs = s.closedTabs.filter((_, i) => i !== at);
        // The editors among them open their files once they are back.
        const editors: [string, ClosedEditor][] = [];
        const revive = (closed: ClosedPane, workspace?: string): PaneTab => {
          const pane = revived(closed, crypto.randomUUID(), workspace);
          if (closed.kind === 'editor') editors.push([pane.id, closed]);
          noteReopened(closed.id, pane.id);
          return pane;
        };
        let next: { tabs: Tab[]; activeTab: string } | null = null;
        if (item.kind === 'pane') {
          const pane = revive(item.tab);
          const spot = { ...item.spot, sibling: item.spot.sibling.map(currentId) };
          const wsId = crypto.randomUUID();
          next = reopenPaneTabs(s, pane, currentId(item.split.id), spot, wsId, item.split);
          if (next?.activeTab === wsId) noteReopened(item.split.id, wsId);
          // Its split is gone (or full): a tab of its own.
          next ??= { tabs: [...s.tabs, pane], activeTab: pane.id };
        } else if (item.kind === 'tab') {
          const tab = revive(item.tab);
          next = { tabs: placeAtSpot([...s.tabs, tab], tab.id, item.spot), activeTab: tab.id };
        } else {
          const wsId = crypto.randomUUID();
          noteReopened(item.split.id, wsId);
          const panes = item.panes.map((p) => revive(p, wsId));
          const ids = new Map(item.panes.map((p, i) => [p.id, panes[i]?.id ?? '']));
          const layout = renameLeaves(item.split.layout, ids);
          if (!layout) return false;
          const shown = new Set(leaves(layout));
          const kept = panes.filter((p) => shown.has(p.id));
          const only = kept.length === 1 ? kept[0] : undefined;
          if (only) {
            const tab = { ...only, workspace: undefined };
            next = { tabs: placeAtSpot([...s.tabs, tab], tab.id, item.spot), activeTab: tab.id };
          } else {
            const mapped = (id: string | null) => (id ? (ids.get(id) ?? null) : null);
            const ws: WorkspaceTab = {
              ...withLayout(
                {
                  ...newWorkspace(wsId, item.split.title, layout, mapped(item.split.focused)),
                  zoomed: mapped(item.split.zoomed),
                },
                layout,
              ),
              ...(item.split.customTitle ? { customTitle: true } : {}),
            };
            next = {
              tabs: placeAtSpot([...s.tabs, ws, ...kept], wsId, item.spot),
              activeTab: wsId,
            };
          }
        }
        set({ ...next, closedTabs });
        const open = new Set(next.tabs.map((t) => t.id));
        for (const [id, closed] of editors) if (open.has(id)) reopenEditor?.(id, closed);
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
        const spot = spotOf(ws.layout, paneId);
        const next = closePaneTabs(s, wsId, paneId);
        if (next) {
          const item: ClosedItem | null =
            isPaneTab(closing) && spot
              ? {
                  kind: 'pane',
                  tab: recorded(closing),
                  split: { id: ws.id, title: ws.title, customTitle: ws.customTitle },
                  spot,
                }
              : null;
          set({ ...next, closedTabs: remember(s.closedTabs, item) });
        } else {
          // The last pane: the tab goes with it, and comes back as a tab of its own.
          const item: ClosedItem | null = isPaneTab(closing)
            ? { kind: 'tab', tab: recorded(closing), spot: tabSpotOf(s.tabs, wsId) }
            : null;
          set({ ...withoutTab(s, wsId), closedTabs: remember(s.closedTabs, item) });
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
      showSidePanel: (sidePanelView) => set({ sidePanelOpen: true, sidePanelView }),
      setSidePanelView: (sidePanelView) => set({ sidePanelView }),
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

/** The tabs without tab `id` (a split with its panes), and the tab to show then. */
function withoutTab(
  s: { tabs: Tab[]; activeTab: string },
  id: string,
): { tabs: Tab[]; activeTab: string } {
  const { tabs, activeTab } = s;
  const idx = tabs.findIndex((t) => t.id === id);
  const closing = tabs[idx];
  if (!closing) return { tabs, activeTab };
  // A workspace takes its panes with it.
  const gone = new Set([id, ...(closing.kind === 'workspace' ? closing.panes : [])]);
  const next = tabs.filter((t) => !gone.has(t.id));
  let active = activeTab;
  if (gone.has(activeTab)) {
    const visible = next.filter((t) => !isHiddenPane(t));
    const before = tabs.slice(0, idx).filter((t) => !isHiddenPane(t) && !gone.has(t.id));
    active = before[before.length - 1]?.id ?? visible[0]?.id ?? VAULT_TAB;
  }
  return { tabs: next, activeTab: active };
}

/**
 * A new pane or tab `id` (not connected) for closed `closed`, in split `workspace` if given:
 * another connection like a closed terminal (which shows the output it had, see
 * `closedOutput.ts`), a file explorer at the same folder, an editor (its files open once it is
 * back, see `setEditorReopener`).
 */
function revived(closed: ClosedPane, id: string, workspace?: string): PaneTab {
  if (closed.kind === 'editor') {
    const editor: Partial<ClosedEditor> = { ...closed };
    delete editor.files;
    delete editor.active;
    return { ...(editor as EditorTab), id, workspace };
  }
  if (closed.kind === 'explorer') return { ...closed, id, workspace };
  // The program that registered how to restore it runs again, as when the tabs are reopened at
  // start (or the one still waiting, if the terminal closed before it ran).
  const pending = readResumeProgram(closed.resume ?? closed.resumePending);
  return {
    ...cloneTerminal(closed, id),
    ...(pending ? { resumePending: pending } : {}),
    log: closed.id,
    workspace,
  };
}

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
    reopenedAs.clear();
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
