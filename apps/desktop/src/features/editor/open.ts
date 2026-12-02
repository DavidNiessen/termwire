// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Opening files and folders in the built-in editor: from a terminal (a clicked file name, the
 * `tw open` command), the file explorer, SFTP, the command palette or a restored session. Picks the
 * editor tab whose folder contains the file, or opens a new one.
 */
import { newId, type FsSource } from '@/lib/ipc';
import { useApp, type EditorTab, type FileRef } from '@/stores/app';

import { isSameOrInside, parentDir } from '../sftp/paths';
import { ensureDoc, newUntitled, revealAt } from './documents';
import { fileName, type ViewerKind } from './fileTypes';
import { currentEditorSettings } from './settings';
import {
  ensureWorkspace,
  sameSource,
  setSidebar,
  showDoc,
  updateWorkspace,
  useEditor,
  workspace,
} from './store';

export interface OpenRequest extends FileRef {
  line?: number;
  column?: number;
  /** Open in a preview tab (single click in a file tree). */
  preview?: boolean;
  /** Force a viewer (e.g. `text` to see an image's source). */
  viewer?: ViewerKind;
  /** The folder to show if a new editor tab is needed (default: the file's folder). */
  root?: FileRef | null;
  /** Open in this editor tab. */
  tabId?: string;
  /** Do not switch to the editor tab (open in the background). */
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

function editorTabs(): EditorTab[] {
  return useApp.getState().tabs.filter((t): t is EditorTab => t.kind === 'editor');
}

/** The editor tab to open `ref` in: the active one or one whose folder holds the file. */
function tabFor(ref: FileRef): EditorTab | null {
  const { activeTab } = useApp.getState();
  const tabs = editorTabs();
  const holds = (t: EditorTab) =>
    t.root ? sameSource(t.root.source, ref.source) && isInside(t.root.path, ref.path) : false;
  const active = tabs.find((t) => t.id === activeTab);
  if (active && (holds(active) || (!active.root && tabs.length === 1))) return active;
  // The deepest folder that holds the file.
  const holding = tabs
    .filter(holds)
    .sort((a, b) => (b.root?.path.length ?? 0) - (a.root?.path.length ?? 0));
  return holding[0] ?? null;
}

function titleFor(root: FileRef | null, file?: string): string {
  if (root) return fileName(root.path) || root.path;
  return file ? fileName(file) : 'Editor';
}

/** Opens a new editor tab on folder `root` (or with no folder). Returns its id. */
export function openEditorTab(root: FileRef | null, title?: string, background = false): string {
  const id = newId();
  const tab: EditorTab = { id, kind: 'editor', title: title ?? titleFor(root), root };
  ensureWorkspace(id, root);
  const app = useApp.getState();
  if (background) useApp.setState((s) => ({ tabs: [...s.tabs, tab] }));
  else app.openTab(tab);
  return id;
}

/** Opens a file in the editor. Returns the editor tab's id. */
export function openInEditor(req: OpenRequest): string {
  const ref: FileRef = { source: req.source, path: req.path };
  const existing = req.tabId ? (editorTabs().find((t) => t.id === req.tabId) ?? null) : tabFor(ref);
  const tabId =
    existing?.id ??
    openEditorTab(
      req.root === undefined ? { source: req.source, path: parentPath(req.path) } : req.root,
      undefined,
      req.background,
    );
  ensureWorkspace(tabId, existing?.root ?? null);
  const docId = ensureDoc(ref, req.viewer);
  const preview = req.preview ?? false;
  showDoc(tabId, docId, preview && currentEditorSettings().previewTabs);
  if (req.line) revealAt(docId, req.line, req.column);
  if (!req.background) useApp.getState().activate(tabId);
  return tabId;
}

/** Opens a folder in a new editor tab (or the tab already showing it). */
export function openFolder(source: FsSource, path: string): string {
  const same = editorTabs().find(
    (t) => t.root && sameSource(t.root.source, source) && t.root.path === path,
  );
  if (same) {
    useApp.getState().activate(same.id);
    setSidebar(same.id, 'explorer');
    return same.id;
  }
  return openEditorTab({ source, path });
}

/** Opens a new, empty file (in the active editor tab, or a new one). */
export function newFile(language?: string, text?: string): string {
  const { activeTab, tabs } = useApp.getState();
  const active = tabs.find((t) => t.id === activeTab && t.kind === 'editor');
  const tabId = active?.id ?? openEditorTab(null);
  ensureWorkspace(tabId, null);
  const docId = newUntitled(language, text);
  showDoc(tabId, docId, false);
  useApp.getState().activate(tabId);
  return tabId;
}

/** Points editor tab `tabId` at another folder. */
export function setRoot(tabId: string, root: FileRef): void {
  useApp.getState().updateTab(tabId, { root, title: titleFor(root) });
  updateWorkspace(tabId, (w) => ({ ...w, root, sidebar: 'explorer' }));
}

/** The editor tab that is active, if any. */
export function activeEditorTab(): EditorTab | null {
  const { tabs, activeTab } = useApp.getState();
  const t = tabs.find((x) => x.id === activeTab);
  return t?.kind === 'editor' ? t : null;
}

/** Whether workspace `tabId` exists in the editor store (it is created on first open). */
export function hasWorkspace(tabId: string): boolean {
  return Boolean(workspace(tabId)) || Boolean(useEditor.getState().workspaces[tabId]);
}
