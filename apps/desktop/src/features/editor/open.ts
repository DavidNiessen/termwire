// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Opening files in the built-in editor, as in Warp: from a terminal (a clicked file name, the
 * `tw open` command), the project explorer, a file explorer, the command palette or a restored
 * session. A file opens in the editor pane you are in (or the one your split has), else as a
 * new editor pane split to the right of the terminal or file explorer you are in, else in an
 * editor tab of its own (see `openTarget`).
 */
import { newId, type FsSource } from '@/lib/ipc';
import { useApp, type EditorTab, type FileRef, type Tab } from '@/stores/app';

import { useExplorer } from '../explorer/store';
import { toFsSource } from '../sftp/actions';
import { isSameOrInside, parentDir } from '../sftp/paths';
import { dirOn, openExplorer, useShownDirs } from '../sftp/store';
import { terminalCwd } from '../terminal/cwdStore';
import { terminalRegistry } from '../terminal/registry';
import { editorOfTab, focusPaneElement, splitEditor, terminalOfTab } from '../workspaces/paneFocus';
import { ensureDoc, newUntitled, revealAt } from './documents';
import { fileName, type ViewerKind } from './fileTypes';
import { contextPane, holds, openTarget, type OpenTarget } from './openTarget';
import { currentEditorSettings } from './settings';
import { discardPane, ensurePane, showDoc, updatePane } from './store';

export interface OpenRequest extends FileRef {
  line?: number;
  column?: number;
  /** Open in a preview tab (single click in a file tree). */
  preview?: boolean;
  /** Force a viewer (e.g. `text` to see an image's source). */
  viewer?: ViewerKind;
  /** The folder of a new editor pane (default: the folder of where it opens, or the file's). */
  root?: FileRef | null;
  /** Open in this editor pane. */
  tabId?: string;
  /** The tab or pane the request came from (the terminal that printed a clicked path…). */
  near?: string;
  /** Not from inside the app (`termwire FILE`): an editor tab of its own. */
  alone?: boolean;
  /** Do not switch to the editor (open in the background). */
  background?: boolean;
}

/** The folder containing `path` (POSIX or Windows); a root stays itself. */
export function parentPath(path: string): string {
  return parentDir(path) ?? path;
}

/** Whether `path` is `dir` or inside it. */
export function isInside(dir: string, path: string): boolean {
  return isSameOrInside(dir, path);
}

/** A new editor pane (not in the tab list yet) on folder `root`. */
export function editorPane(root: FileRef | null, title?: string): EditorTab {
  const id = newId();
  ensurePane(id, root);
  return {
    id,
    kind: 'editor',
    title: title ?? (root ? fileName(root.path) || root.path : 'Editor'),
    root,
  };
}

/**
 * Opens a new editor tab on folder `root` (or with no folder), showing documents `docs`, before
 * tab `beforeId` (or last). Returns its id.
 */
export function openEditorTab(
  root: FileRef | null,
  docs: string[] = [],
  opts: { title?: string; background?: boolean; beforeId?: string | null } = {},
): string {
  const tab = editorPane(root, opts.title);
  for (const d of docs) showDoc(tab.id, d, false);
  const app = useApp.getState();
  if (opts.background) useApp.setState((s) => ({ tabs: [...s.tabs, tab] }));
  else app.openTab(tab);
  if (opts.beforeId !== undefined) app.placeTab(tab.id, opts.beforeId);
  return tab.id;
}

/** The folder a terminal, file explorer or editor pane works in, on the machine of `ref`. */
function folderOf(tab: Tab | undefined, ref: FileRef | null): FileRef | null {
  if (!tab || !ref) return null;
  if (tab.kind === 'editor') return tab.root;
  if (tab.kind === 'explorer') {
    const dir = dirOn(tab.place, useShownDirs.getState().dirs[tab.id]);
    return dir ? { source: toFsSource(tab.place), path: dir } : null;
  }
  if (tab.kind !== 'terminal') return null;
  const pinned = useExplorer.getState().pinned;
  if (pinned?.terminal === tab.id && holds(pinned, ref)) return pinned;
  const cwd = terminalCwd(tab, undefined, () => terminalRegistry.get(tab.id)?.cwd() ?? null);
  // The working directory is on the terminal's machine, which is where its files come from.
  return cwd ? { source: ref.source, path: cwd } : null;
}

/** The folder of a new editor pane for `ref` opened beside `nextTo`. */
function rootFor(
  ref: FileRef | null,
  nextTo: Tab | undefined,
  asked?: FileRef | null,
): FileRef | null {
  if (asked !== undefined && (asked === null || !ref || holds(asked, ref))) return asked;
  const near = folderOf(nextTo, ref);
  if (near && holds(near, ref)) return near;
  return ref ? { source: ref.source, path: parentPath(ref.path) } : null;
}

/** Shows pane `id` (switching to its tab) and gives it the keyboard. */
export function revealPane(id: string): void {
  const s = useApp.getState();
  const tab = s.tabs.find((t) => t.id === id);
  if (!tab) return;
  const ws = 'workspace' in tab && tab.workspace ? tab.workspace : null;
  s.activate(ws ?? id);
  if (ws) {
    const split = useApp.getState().tabs.find((t) => t.id === ws);
    // A maximized split shows the pane that the file opened in.
    if (split?.kind === 'workspace' && split.zoomed && split.zoomed !== id) {
      s.updateTab(ws, { zoomed: null });
    }
    s.focusPane(ws, id);
  }
  requestAnimationFrame(() => focusPaneElement(id));
}

/** Where a document for `ref` opens now (see `openTarget`). */
export function targetFor(
  ref: FileRef | null,
  req: { tabId?: string | undefined; near?: string | undefined; alone?: boolean | undefined },
): OpenTarget {
  const { tabs, activeTab } = useApp.getState();
  if (req.alone && !req.tabId) return openTarget(tabs, '', ref, {}, () => null);
  return openTarget(tabs, activeTab, ref, req, (ws) => splitEditor(ws, tabs)?.id ?? null);
}

/**
 * Shows document `docId` (of file `ref`, if it has one) where the rules put it. Returns the id
 * of the editor pane it shows in.
 */
export function openDoc(
  docId: string,
  ref: FileRef | null,
  req: Omit<OpenRequest, 'source' | 'path'> = {},
): string {
  const preview = (req.preview ?? false) && currentEditorSettings().previewTabs;
  const target = targetFor(ref, req);
  const s = useApp.getState();
  let paneId: string | null = null;
  if (target.kind === 'pane') {
    paneId = target.id;
    ensurePane(paneId, null);
    showDoc(paneId, docId, preview);
  } else if (target.kind === 'split') {
    const nextTo = s.tabs.find((t) => t.id === target.nextTo);
    const pane = editorPane(rootFor(ref, nextTo, req.root));
    showDoc(pane.id, docId, preview);
    const wasActive =
      s.activeTab === target.nextTo ||
      (nextTo && 'workspace' in nextTo && s.activeTab === nextTo.workspace);
    if (s.splitPane(target.nextTo, 'right', pane, newId())) {
      paneId = pane.id;
      if (req.background) {
        // Beside where it came from, without taking the keyboard or the tab bar there.
        const opened = useApp.getState().tabs.find((t) => t.id === pane.id);
        const wsId = opened?.kind === 'editor' ? opened.workspace : undefined;
        if (wsId) useApp.getState().updateTab(wsId, { focused: target.nextTo });
        if (!wasActive) useApp.setState({ activeTab: s.activeTab });
      }
    } else {
      discardPane(pane.id);
    }
  } else if (target.id) {
    paneId = target.id;
    showDoc(paneId, docId, preview);
  }
  if (!paneId) {
    const root =
      req.root !== undefined
        ? req.root
        : ref
          ? { source: ref.source, path: parentPath(ref.path) }
          : null;
    paneId = openEditorTab(root, [], { background: req.background ?? false });
    showDoc(paneId, docId, preview);
  }
  if (!req.background) revealPane(paneId);
  return paneId;
}

/** Opens a file in the editor. Returns the id of the editor pane it shows in. */
export function openInEditor(req: OpenRequest): string {
  const ref: FileRef = { source: req.source, path: req.path };
  const docId = ensureDoc(ref, req.viewer);
  const paneId = openDoc(docId, ref, req);
  if (req.line) revealAt(docId, req.line, req.column);
  return paneId;
}

/** A file explorer place for a folder (`null` for the files of a terminal session). */
function placeFor(source: FsSource, path: string) {
  if (source.type === 'local') return { kind: 'local' as const, path };
  if (source.type === 'remote') return { kind: 'remote' as const, hostId: source.hostId, path };
  return null;
}

/**
 * Shows a folder: in the project explorer beside the terminal you are in (as `tw files DIR`
 * does), else in a file explorer tab.
 */
export function openFolder(source: FsSource, path: string, near?: string): void {
  const s = useApp.getState();
  const ctx = contextPane(s.tabs, s.activeTab, near);
  const top = s.tabs.find((t) => t.id === (ctx?.workspace ?? ctx?.id));
  const term = ctx?.kind === 'terminal' ? ctx : terminalOfTab(top, s.tabs);
  const explorer = useExplorer.getState();
  if (term) {
    explorer.pin({
      terminal: term.id,
      cwd: terminalCwd(term, undefined, () => terminalRegistry.get(term.id)?.cwd() ?? null),
      source,
      path,
    });
  } else {
    const editor = ctx?.kind === 'editor' ? ctx : editorOfTab(top, s.tabs);
    if (editor) {
      setRoot(editor.id, { source, path });
    } else {
      const place = placeFor(source, path);
      if (place) openExplorer(place);
      return;
    }
  }
  explorer.setView('files');
  explorer.setOpen(true);
}

/** Opens a new, empty file (in the editor pane you are in, or beside where you are). */
export function newFile(language?: string, text?: string, near?: string): string {
  return openDoc(newUntitled(language, text), null, near ? { near } : {});
}

/** Points editor pane `id` at another folder. */
export function setRoot(id: string, root: FileRef): void {
  const tab = useApp.getState().tabs.find((t) => t.id === id);
  if (tab?.kind !== 'editor') return;
  useApp.getState().updateTab(id, { root });
  updatePane(id, (p) => ({ ...p, root }));
}

/** The editor pane you are in, or that the active split opens files in. */
export function activeEditorPane(): EditorTab | null {
  const { tabs, activeTab } = useApp.getState();
  return editorOfTab(
    tabs.find((t) => t.id === activeTab),
    tabs,
  );
}
