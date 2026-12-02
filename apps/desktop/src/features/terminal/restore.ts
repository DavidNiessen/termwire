// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Restoring tabs on start (opt-in, Settings → Terminal): the open terminal tabs, split
 * workspaces (of terminals and file explorers) and file explorer tabs are saved in the
 * device-only vault settings document `openTabs` (encrypted like the rest of the vault, not
 * synced) and reopened, as new connections, after the next unlock. Only references are saved —
 * host ids, titles, working directories and the folders a file explorer shows — never
 * credentials or output.
 */
import { useEffect, useRef } from 'react';

import { commands, newId } from '@/lib/ipc';
import { useSettings } from '@/lib/queries';
import { useApp, type ExplorerTab, type PaneTab, type Tab, type TerminalTab } from '@/stores/app';

import { dirOn, useShownDirs, type PaneSource } from '../sftp/store';
import { newWorkspace } from '../workspaces/paneOps';
import {
  deserializeLayout,
  insertAt,
  leaf,
  removeLeaf,
  serializeLayout,
  type PaneNode,
  type SavedLayout,
} from '../workspaces/paneTree';
import { terminalRegistry } from './registry';
import { DEFAULT_TERMINAL_SETTINGS, type TerminalSettings } from './settings';

export const OPEN_TABS_DOC = 'openTabs';

type SavedTerminal = Pick<
  TerminalTab,
  'title' | 'hostId' | 'protocol' | 'quick' | 'serial' | 'cwd' | 'profileId' | 'customTitle'
>;

/** A file explorer: a tab, or a pane of a split. */
export interface SavedExplorer {
  kind: 'explorer';
  title: string;
  customTitle?: boolean | undefined;
  place: PaneSource;
}

/** A pane of a split: a terminal (saved without a `kind`) or a file explorer. */
export type SavedPane = SavedTerminal | SavedExplorer;

/**
 * A file explorer tab as saved before file explorers became panes: one place, or two side by
 * side (restored as a split of two file explorers).
 */
interface LegacyExplorer {
  kind: 'explorer';
  title: string;
  customTitle?: boolean | undefined;
  left: PaneSource;
  right: PaneSource | null;
}

export type SavedTab =
  | { kind: 'terminal'; tab: SavedTerminal }
  | { kind: 'workspace'; title: string; panes: SavedPane[]; layout?: SavedLayout | null }
  | SavedExplorer
  | LegacyExplorer;

export interface SavedTabs {
  tabs: SavedTab[];
  /** Index of the active tab in `tabs`, if a session tab was active. */
  active: number | null;
}

function saveTerminal(t: TerminalTab): SavedTerminal {
  return {
    title: t.title,
    hostId: t.hostId,
    protocol: t.protocol,
    quick: t.quick,
    serial: t.serial,
    cwd: t.protocol === 'local' ? (terminalRegistry.get(t.id)?.cwd() ?? t.cwd) : undefined,
    profileId: t.protocol === 'local' ? t.profileId : undefined,
    customTitle: t.customTitle,
  };
}

/** A saved pane place, if it is one (the document may come from another version). */
function place(p: unknown): PaneSource | null {
  if (typeof p !== 'object' || p === null) return null;
  const v = p as Record<string, unknown>;
  const path = typeof v.path === 'string' ? v.path : null;
  if (v.kind === 'local') return { kind: 'local', path };
  if (v.kind === 'remote' && typeof v.hostId === 'string') {
    return { kind: 'remote', hostId: v.hostId, path };
  }
  return null;
}

function saveExplorer(t: ExplorerTab): SavedExplorer {
  // The folder it shows (the home folder resolved), so it comes back there.
  const path = dirOn(t.place, useShownDirs.getState().dirs[t.id]);
  return {
    kind: 'explorer',
    title: t.title,
    customTitle: t.customTitle,
    place: { ...t.place, path },
  };
}

/** What to save for the tabs in `tabs` (log viewers and editors are left out). */
export function snapshot(tabs: Tab[], activeTab: string): SavedTabs {
  const out: SavedTab[] = [];
  let active: number | null = null;
  for (const t of tabs) {
    if (t.kind === 'terminal' && !t.workspace) {
      if (t.id === activeTab) active = out.length;
      out.push({ kind: 'terminal', tab: saveTerminal(t) });
    } else if (t.kind === 'explorer' && !t.workspace) {
      if (t.id === activeTab) active = out.length;
      out.push(saveExplorer(t));
    } else if (t.kind === 'workspace') {
      const panes = t.panes
        .map((id) => tabs.find((x) => x.id === id))
        .filter((x): x is PaneTab => x?.kind === 'terminal' || x?.kind === 'explorer');
      if (panes.length === 0) continue;
      if (t.id === activeTab) active = out.length;
      out.push({
        kind: 'workspace',
        title: t.title,
        panes: panes.map((p) => (p.kind === 'terminal' ? saveTerminal(p) : saveExplorer(p))),
        layout: serializeLayout(
          t.layout,
          panes.map((x) => x.id),
        ),
      });
    }
  }
  return { tabs: out, active };
}

function terminal(saved: SavedTerminal, workspace?: string): TerminalTab {
  return {
    ...saved,
    id: newId(),
    kind: 'terminal',
    sessionId: null,
    status: 'connecting',
    unread: false,
    workspace,
  };
}

/** A file explorer for a saved one at `at` (`null` if the place is not understood). */
function explorer(
  s: { title?: unknown; customTitle?: unknown },
  at: unknown,
  workspace?: string,
): ExplorerTab | null {
  const p = place(at);
  if (!p) return null;
  return {
    id: newId(),
    kind: 'explorer',
    title: typeof s.title === 'string' ? s.title : '',
    place: p,
    customTitle: s.customTitle === true ? true : undefined,
    workspace,
  };
}

/** A split tab `id` of `panes` laid out as `layout`, or the pane on its own if only one is left. */
function workspace(id: string, title: string, layout: PaneNode | null, panes: PaneTab[]): Tab[] {
  if (!layout || panes.length === 0) return [];
  const [only] = panes;
  if (panes.length === 1 && only) return [{ ...only, workspace: undefined }];
  return [newWorkspace(id, title, layout), ...panes];
}

/** Tabs (new ids, not connected) for a snapshot, and which one to activate. */
export function restoreTabs(saved: SavedTabs): { tabs: Tab[]; active: string | null } {
  const tabs: Tab[] = [];
  let active: string | null = null;
  saved.tabs.forEach((s, i) => {
    let opened: Tab[];
    if (s.kind === 'terminal') {
      opened = [terminal(s.tab)];
    } else if (s.kind === 'explorer' && 'left' in s) {
      // Saved by an older version: a second pane becomes a split of two file explorers.
      const id = newId();
      const left = explorer(s, s.left, id);
      const right = s.right ? explorer({ title: '' }, s.right, id) : null;
      if (!left) return;
      opened = right
        ? workspace(id, left.title, insertAt(leaf(left.id), left.id, 'right', leaf(right.id)), [
            left,
            right,
          ])
        : [{ ...left, workspace: undefined }];
    } else if (s.kind === 'explorer') {
      const tab = explorer(s, s.place);
      if (!tab) return;
      opened = [tab];
    } else {
      const id = newId();
      const ids = s.panes.map(() => newId());
      let layout = deserializeLayout(s.layout, ids);
      const panes: PaneTab[] = [];
      s.panes.forEach((p, n) => {
        const paneId = ids[n] ?? newId();
        const pane = 'kind' in p ? explorer(p, p.place, id) : terminal(p, id);
        if (pane) panes.push({ ...pane, id: paneId });
        else if (layout) layout = removeLeaf(layout, paneId);
      });
      opened = workspace(id, s.title, layout, panes);
    }
    if (opened.length === 0) return;
    tabs.push(...opened);
    if (i === saved.active) active = opened[0]?.id ?? null;
  });
  return { tabs, active };
}

/** Saves the open tabs while "Restore tabs" is on, and reopens them once after unlocking. */
export function useTabRestore(): void {
  const { settings, loading } = useSettings<TerminalSettings>(
    'terminal',
    DEFAULT_TERMINAL_SETTINGS,
  );
  const restored = useRef(false);
  const enabled = settings.restoreTabs;

  // Reopen once, after the settings are known.
  useEffect(() => {
    if (loading || restored.current) return;
    restored.current = true;
    if (!enabled || useApp.getState().tabs.length > 0) return;
    void commands
      .getSettings(OPEN_TABS_DOC)
      .then((v) => {
        const saved = v as SavedTabs | null;
        if (!saved || !Array.isArray(saved.tabs) || saved.tabs.length === 0) return;
        const { tabs, active } = restoreTabs(saved);
        useApp.setState((s) => ({
          tabs: [...s.tabs, ...tabs],
          activeTab: active ?? s.activeTab,
        }));
      })
      .catch(() => undefined);
  }, [loading, enabled]);

  // Save on changes (debounced), and clear the document when the option is turned off.
  useEffect(() => {
    if (loading) return;
    if (!enabled) {
      void commands.saveSettings(OPEN_TABS_DOC, null, true).catch(() => undefined);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    let last = '';
    const save = () => {
      const { tabs, activeTab } = useApp.getState();
      const snap = snapshot(tabs, activeTab);
      const json = JSON.stringify(snap);
      if (json === last) return;
      last = json;
      void commands.saveSettings(OPEN_TABS_DOC, snap, true).catch(() => undefined);
    };
    const unsubscribe = useApp.subscribe((s, prev) => {
      if (s.tabs === prev.tabs && s.activeTab === prev.activeTab) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(save, 1000);
    });
    // Working directories change without a tab change; pick them up now and then.
    const interval = setInterval(save, 30_000);
    return () => {
      unsubscribe();
      clearInterval(interval);
      if (timer) clearTimeout(timer);
    };
  }, [loading, enabled]);
}
