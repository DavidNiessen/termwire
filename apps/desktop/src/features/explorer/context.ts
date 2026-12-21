// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * What the project explorer follows: the terminal of the active tab (the focused pane, or the
 * split's terminal focused last), or — in a tab without a terminal — its editor pane, whose
 * folder it then shows.
 */
import type { FsSource } from '@/lib/ipc';
import {
  clearingTabs,
  useApp,
  type EditorTab,
  type FileRef,
  type Tab,
  type TerminalTab,
} from '@/stores/app';

import { parentPath } from '../editor/open';
import { holds } from '../editor/openTarget';
import { sourceKey, useEditor } from '../editor/store';
import { clearExpanded, pruneExpanded } from '../files/FileTree';
import { terminalCwd } from '../terminal/cwdStore';
import { terminalRegistry } from '../terminal/registry';
import { editorOfTab, terminalOfTab } from '../workspaces/paneFocus';
import { useExplorer } from './store';

export interface ExplorerOwner {
  term: TerminalTab | null;
  /** The editor pane of the active tab (files open there; its folder without a terminal). */
  editor: EditorTab | null;
}

/** What the explorer follows in tab `activeTab`. */
export function explorerOwner(tabs: Tab[], activeTab: string): ExplorerOwner {
  const tab = tabs.find((t) => t.id === activeTab);
  return { term: terminalOfTab(tab, tabs), editor: editorOfTab(tab, tabs) };
}

/** The folder of editor pane `id`: its root, else the folder of the file it shows. */
export function editorFolder(id: string): FileRef | null {
  const { panes, docs } = useEditor.getState();
  const p = panes[id];
  if (p?.root) return p.root;
  const ref = p?.active ? docs[p.active]?.ref : null;
  return ref ? { source: ref.source, path: parentPath(ref.path) } : null;
}

/** The working directory of terminal `term`, as far as it is known. */
export function cwdOf(term: TerminalTab): string | null {
  return terminalCwd(term, undefined, () => terminalRegistry.get(term.id)?.cwd() ?? null);
}

/**
 * Shows file `ref` in the project explorer: opens it on the files view with the file's folders
 * expanded. A file outside the folder shown points the explorer at the file's folder.
 */
export function revealInExplorer(ref: FileRef): void {
  const { tabs, activeTab } = useApp.getState();
  const { term, editor } = explorerOwner(tabs, activeTab);
  const owner = term ?? editor;
  const explorer = useExplorer.getState();
  const cwd = term ? cwdOf(term) : null;
  const pinned = explorer.pinned?.terminal === owner?.id && explorer.pinned?.cwd === cwd;
  const shown: FileRef | null = pinned
    ? explorer.pinned
    : term
      ? cwd
        ? { source: ref.source, path: cwd }
        : null
      : editor
        ? editorFolder(editor.id)
        : null;
  if (owner && !holds(shown, ref)) {
    explorer.pin({ terminal: owner.id, cwd, source: ref.source, path: parentPath(ref.path) });
  }
  explorer.setReveal(ref);
  explorer.show('files');
}

/** The id of the explorer's tree of folder `path` of `source` (its expanded folders are kept). */
export function explorerTreeId(source: FsSource, path: string): string {
  return `explorer:${sourceKey(source)}:${path}`;
}

/**
 * Whether the explorer tree `treeId` can still show again with `tabs` open: not one on the file
 * channel of a terminal session that is gone.
 */
export function treeLives(treeId: string, tabs: readonly Tab[]): boolean {
  const prefix = 'explorer:session:';
  if (!treeId.startsWith(prefix)) return true;
  return tabs.some(
    (t) => t.kind === 'terminal' && t.sessionId && treeId.startsWith(`${prefix}${t.sessionId}:`),
  );
}

// Expanded folders are kept per tree while the tree is hidden; nothing of the vault stays once
// it locks, and trees of sessions that closed cannot show again.
useApp.subscribe((s, prev) => {
  if (s.tabs === prev.tabs) return;
  if (clearingTabs()) clearExpanded();
  else pruneExpanded((id) => treeLives(id, s.tabs));
});
