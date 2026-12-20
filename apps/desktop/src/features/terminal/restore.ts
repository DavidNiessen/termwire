// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Restoring tabs on start (opt-in, Settings → Terminal): the open terminal tabs, split
 * workspaces (of terminals, file explorers and editors) and file explorer tabs are saved in the
 * device-only vault settings document `openTabs` (encrypted like the rest of the vault, not
 * synced) and reopened, as new connections, after the next unlock. Only references are saved —
 * host ids, titles, working directories, the folders a file explorer shows and the files an
 * editor pane has open — never credentials or file contents. A terminal's output is kept in a
 * document of its own, if "Keep their output" is on (see `savedLog.ts`). With "Resume
 * programs", a terminal is saved with the program running in it that registered how to restore
 * it, and runs it again once reopened (see `resume.ts`). A local terminal that runs in the
 * session host is saved with its id there, and a reopened tab attaches to it if it still runs.
 * Editor tabs on their own are restored by the editor (see `features/editor/restore.ts`).
 */
import { useEffect, useRef } from 'react';

import { commands, newId } from '@/lib/ipc';
import { useSettings } from '@/lib/queries';
import { deleteSettings, readSettings, saveSettings } from '@/lib/settingsWrites';
import {
  clearingTabs,
  useApp,
  type EditorTab,
  type ExplorerTab,
  type PaneTab,
  type Tab,
  type TerminalTab,
} from '@/stores/app';

import { readContainerAction, readPlacedContainer } from '../containers/model';
import { migrateEditor, restoreEditor, saveEditor, type SavedEditor } from '../editor/restore';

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
import { readResumeProgram, type ResumeProgram } from './resume';
import { LOG_DOC_PREFIX, logDoc } from './savedLog';
import { DEFAULT_TERMINAL_SETTINGS, type TerminalSettings } from './settings';

export const OPEN_TABS_DOC = 'openTabs';

type SavedTerminal = Pick<
  TerminalTab,
  | 'title'
  | 'hostId'
  | 'protocol'
  | 'quick'
  | 'serial'
  | 'cwd'
  | 'profileId'
  | 'customTitle'
  | 'log'
  | 'container'
  | 'hosted'
> & {
  /** The program to run again (see `resume.ts`), with "Resume programs" on. */
  resume?: ResumeProgram | undefined;
};

/** A file explorer: a tab, or a pane of a split. */
export interface SavedExplorer {
  kind: 'explorer';
  title: string;
  customTitle?: boolean | undefined;
  place: PaneSource;
}

/** An editor pane of a split: its folder and files. */
export type SavedEditorPane = { kind: 'editor' } & SavedEditor;

/** A pane of a split: a terminal (saved without a `kind`), a file explorer or an editor. */
export type SavedPane = SavedTerminal | SavedExplorer | SavedEditorPane;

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
  | {
      kind: 'workspace';
      title: string;
      customTitle?: boolean | undefined;
      panes: SavedPane[];
      layout?: SavedLayout | null;
    }
  | SavedExplorer
  | LegacyExplorer;

export interface SavedTabs {
  tabs: SavedTab[];
  /** Index of the active tab in `tabs`, if a session tab was active. */
  active: number | null;
}

/** What is saved besides the tabs themselves. */
export interface SnapshotOptions {
  /** Save the program each terminal is to run again ("Resume programs"). */
  resume: boolean;
}

function saveTerminal(t: TerminalTab, options: SnapshotOptions): SavedTerminal {
  // The program running now, or the one a reopened tab has not run yet (asking, or waiting for
  // its prompt): quitting again before then keeps it for next time.
  const resume = options.resume ? (t.resume ?? t.resumePending ?? undefined) : undefined;
  return {
    ...(resume ? { resume } : {}),
    title: t.title,
    hostId: t.hostId,
    protocol: t.protocol,
    quick: t.quick,
    serial: t.serial,
    cwd: t.protocol === 'local' ? (terminalRegistry.get(t.id)?.cwd() ?? t.cwd) : undefined,
    profileId: t.protocol === 'local' ? t.profileId : undefined,
    // A terminal that kept running in the session host: reopened, the tab attaches to it.
    hosted: t.protocol === 'local' ? t.hosted : undefined,
    // A container is found again by name (Docker, Podman) or by its pod's workload.
    container: t.protocol === 'container' ? t.container : undefined,
    customTitle: t.customTitle,
    // Its output, if kept, is saved under its id (see `savedLog.ts`).
    log: t.id,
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
  if (v.kind === 'container') {
    const c = readPlacedContainer(v);
    return c ? { kind: 'container', ...c, path } : null;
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

/**
 * What to save for the tabs in `tabs` (log viewers and editor tabs are left out; editor panes
 * of splits are saved with `editor`).
 */
export function snapshot(
  tabs: Tab[],
  activeTab: string,
  editor: (tab: EditorTab) => SavedEditor | null = saveEditor,
  options: SnapshotOptions = { resume: false },
): SavedTabs {
  const out: SavedTab[] = [];
  let active: number | null = null;
  for (const t of tabs) {
    if (t.kind === 'terminal' && !t.workspace) {
      if (t.id === activeTab) active = out.length;
      out.push({ kind: 'terminal', tab: saveTerminal(t, options) });
    } else if (t.kind === 'explorer' && !t.workspace) {
      if (t.id === activeTab) active = out.length;
      out.push(saveExplorer(t));
    } else if (t.kind === 'workspace') {
      const saved: { id: string; pane: SavedPane }[] = [];
      for (const id of t.panes) {
        const p = tabs.find((x) => x.id === id);
        if (p?.kind === 'terminal') saved.push({ id, pane: saveTerminal(p, options) });
        else if (p?.kind === 'explorer') saved.push({ id, pane: saveExplorer(p) });
        else if (p?.kind === 'editor') {
          // An editor without files worth keeping is left out.
          const e = editor(p);
          if (e) saved.push({ id, pane: { kind: 'editor', ...e } });
        }
      }
      if (saved.length === 0) continue;
      if (t.id === activeTab) active = out.length;
      out.push({
        kind: 'workspace',
        title: t.title,
        customTitle: t.customTitle,
        panes: saved.map((x) => x.pane),
        layout: serializeLayout(
          t.layout,
          saved.map((x) => x.id),
        ),
      });
    }
  }
  return { tabs: out, active };
}

/** A terminal for a saved one (`null` for a container tab whose container is not understood). */
function terminal(saved: SavedTerminal, workspace?: string): TerminalTab | null {
  let container: TerminalTab['container'];
  if (saved.protocol === 'container') {
    const c = readPlacedContainer(saved.container);
    const action = readContainerAction(
      (saved.container as { action?: unknown } | undefined)?.action,
    );
    if (!c || !action) return null;
    container = { ...c, action };
  }
  const { resume, hosted, ...rest } = saved;
  const pending = readResumeProgram(resume);
  return {
    ...rest,
    container,
    hosted: saved.protocol === 'local' ? readHostedId(hosted) : undefined,
    ...(pending ? { resumePending: pending } : {}),
    id: newId(),
    kind: 'terminal',
    sessionId: null,
    status: 'connecting',
    unread: false,
    workspace,
  };
}

/** A session host terminal id (32 hex digits), if `v` is one (the document may be old). */
export function readHostedId(v: unknown): string | undefined {
  return typeof v === 'string' && /^[0-9a-f]{32}$/.test(v) ? v : undefined;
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
function workspace(
  id: string,
  title: string,
  layout: PaneNode | null,
  panes: PaneTab[],
  customTitle?: boolean,
): Tab[] {
  if (!layout || panes.length === 0) return [];
  const [only] = panes;
  if (panes.length === 1 && only) return [{ ...only, workspace: undefined }];
  const ws = newWorkspace(id, title, layout);
  return [customTitle ? { ...ws, customTitle } : ws, ...panes];
}

/**
 * Tabs (new ids, not connected) for a snapshot, which one to activate, and the files to open in
 * its editor panes (see `restoreEditor`).
 */
export function restoreTabs(saved: SavedTabs): {
  tabs: Tab[];
  active: string | null;
  editors: { id: string; saved: SavedEditor }[];
} {
  const tabs: Tab[] = [];
  const editors: { id: string; saved: SavedEditor }[] = [];
  let active: string | null = null;
  saved.tabs.forEach((s, i) => {
    let opened: Tab[];
    if (s.kind === 'terminal') {
      const tab = terminal(s.tab);
      if (!tab) return;
      opened = [tab];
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
        let pane: PaneTab | null;
        if (!('kind' in p)) pane = terminal(p, id);
        else if (p.kind === 'explorer') pane = explorer(p, p.place, id);
        else {
          const e = migrateEditor(p);
          pane =
            e && e.files.length > 0
              ? { id: paneId, kind: 'editor', title: e.title, root: e.root, workspace: id }
              : null;
          if (pane && e) editors.push({ id: paneId, saved: e });
        }
        if (pane) panes.push({ ...pane, id: paneId });
        else if (layout) layout = removeLeaf(layout, paneId);
      });
      opened = workspace(id, s.title, layout, panes, s.customTitle === true);
    }
    if (opened.length === 0) return;
    tabs.push(...opened);
    if (i === saved.active) active = opened[0]?.id ?? null;
  });
  return { tabs, active, editors };
}

/** The ids the output of the saved terminals is kept under (see `savedLog.ts`). */
export function savedLogs(saved: SavedTabs | null): string[] {
  if (!saved || !Array.isArray(saved.tabs)) return [];
  const terminals = saved.tabs.flatMap((t) =>
    t.kind === 'terminal' ? [t.tab] : t.kind === 'workspace' ? t.panes : [],
  );
  return terminals.flatMap((p) => (!('kind' in p) && typeof p.log === 'string' ? [p.log] : []));
}

/** How long after unlocking the saved output no tab shows any more is looked for. */
const PRUNE_DELAY_MS = 5000;

/**
 * Deletes the saved output of terminals (see `savedLog.ts`) that no tab will show: all but
 * that of the open terminal tabs, the output they were reopened with, and the output the saved
 * tabs will reopen with. Earlier versions left it behind whenever a tab closed, and every
 * unlock decrypts all of it.
 */
export async function pruneSavedLogs(): Promise<void> {
  const names = await commands.listSettings(LOG_DOC_PREFIX);
  if (names.length === 0) return;
  const saved = (await readSettings(OPEN_TABS_DOC)) as SavedTabs | null;
  const keep = new Set(savedLogs(saved).map(logDoc));
  for (const t of useApp.getState().tabs) {
    if (t.kind !== 'terminal') continue;
    keep.add(logDoc(t.id));
    if (t.log) keep.add(logDoc(t.log));
  }
  // One at a time: each is a write to the vault.
  for (const name of names) {
    if (!keep.has(name)) await deleteSettings(name).catch(() => undefined);
  }
}

/** Prunes the saved output (see `pruneSavedLogs`) once the app has started. */
function pruneSoon(): void {
  setTimeout(() => {
    // The vault may have been locked meanwhile (the commands then fail): next time.
    void pruneSavedLogs().catch(() => undefined);
  }, PRUNE_DELAY_MS);
}

/**
 * Which tabs are open (their ids), to tell opening and closing from other changes; with the
 * session host terminals they show, which are saved at once too (locking right after must not
 * lose them).
 */
function opened(tabs: Tab[]): string {
  return tabs
    .map((t) => (t.kind === 'terminal' && t.hosted ? `${t.id}:${t.hosted}` : t.id))
    .join(' ');
}

/** Saves the open tabs while "Restore tabs" is on, and reopens them once after unlocking. */
export function useTabRestore(): void {
  const { settings, loading } = useSettings<TerminalSettings>(
    'terminal',
    DEFAULT_TERMINAL_SETTINGS,
  );
  const restored = useRef(false);
  /** The saved tabs were reopened (or there was nothing to reopen). */
  const reopened = useRef(false);
  const enabled = settings.restoreTabs;
  // Read when saving: turning it off saves the tabs again without their programs.
  const resumeRef = useRef(settings.resumePrograms);
  const saveRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (resumeRef.current === settings.resumePrograms) return;
    resumeRef.current = settings.resumePrograms;
    saveRef.current?.();
  }, [settings.resumePrograms]);

  // Reopen once, after the settings are known.
  useEffect(() => {
    if (loading || restored.current) return;
    restored.current = true;
    if (!enabled || useApp.getState().tabs.length > 0) {
      reopened.current = true;
      return;
    }
    void commands
      .getSettings(OPEN_TABS_DOC)
      .then((v) => {
        const saved = v as SavedTabs | null;
        if (!saved || !Array.isArray(saved.tabs) || saved.tabs.length === 0) return;
        const { tabs, active, editors } = restoreTabs(saved);
        for (const e of editors) restoreEditor(e.id, e.saved);
        useApp.setState((s) => ({
          tabs: [...s.tabs, ...tabs],
          activeTab: active ?? s.activeTab,
        }));
      })
      .catch(() => undefined)
      // Once the reopened tabs have started.
      .finally(() => {
        reopened.current = true;
        pruneSoon();
      });
  }, [loading, enabled]);

  // Save on changes (debounced), and clear the document when the option is turned off.
  useEffect(() => {
    if (loading) return;
    if (!enabled) {
      // The saved tabs go, and the output kept for them with them.
      void deleteSettings(OPEN_TABS_DOC)
        .catch(() => undefined)
        .finally(() => pruneSoon());
      return;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    let last = '';
    const save = () => {
      const { tabs, activeTab } = useApp.getState();
      const snap = snapshot(tabs, activeTab, saveEditor, { resume: resumeRef.current });
      const json = JSON.stringify(snap);
      if (json === last) return;
      last = json;
      void saveSettings(OPEN_TABS_DOC, snap, true).catch(() => undefined);
    };
    // Only once the reopened tabs are in (saving before would replace them with none).
    saveRef.current = () => {
      if (reopened.current && !clearingTabs()) save();
    };
    const unsubscribe = useApp.subscribe((s, prev) => {
      if (s.tabs === prev.tabs && s.activeTab === prev.activeTab) return;
      if (timer) clearTimeout(timer);
      timer = null;
      // Locking empties the tab list: those tabs are to come back.
      if (clearingTabs()) return;
      // A tab opened or closed (or attached to a terminal in the session host) is saved at
      // once, as the app may be quit right after (a tab closed just before would come back);
      // titles and the active tab can wait a moment.
      if (opened(s.tabs) !== opened(prev.tabs)) save();
      else timer = setTimeout(save, 1000);
    });
    // Working directories change without a tab change; pick them up now and then.
    const interval = setInterval(save, 30_000);
    // Quitting: what is still waiting is saved now.
    const flush = () => {
      if (timer) save();
    };
    window.addEventListener('pagehide', flush);
    return () => {
      saveRef.current = null;
      unsubscribe();
      clearInterval(interval);
      window.removeEventListener('pagehide', flush);
      if (timer) clearTimeout(timer);
    };
  }, [loading, enabled]);
}
