// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The terminal beside an editor pane (Ctrl+`, run file, run selection, save with sudo): a
 * terminal pane of the same split, or else a new one split below the editor, in the editor's
 * folder — a local shell, or a new connection to the host for a folder on a server.
 */
import { toast } from 'sonner';

import { newId } from '@/lib/ipc';
import i18n from '@/lib/i18n';
import { useApp, type EditorTab, type FileRef } from '@/stores/app';

import { terminalTabAt } from '../files/actions';
import { terminalRegistry } from '../terminal/registry';
import { localTerminalTab } from '../terminal/tabActions';
import {
  focusPaneElement,
  focusRequest,
  mayStillFocus,
  splitTerminal,
  type FocusRequest,
} from '../workspaces/paneFocus';
import { MAX_PANES } from '../workspaces/paneTree';
import { parentPath } from './open';
import { useEditor } from './store';

/** Where a new terminal for an editor starts: its folder, else the shown file's folder. */
function folderOf(tab: EditorTab): FileRef | null {
  const p = useEditor.getState().panes[tab.id];
  const root = p?.root ?? tab.root;
  if (root) return root;
  const ref = p?.active ? useEditor.getState().docs[p.active]?.ref : null;
  return ref ? { source: ref.source, path: parentPath(ref.path) } : null;
}

/**
 * The terminal beside editor pane `id`: a terminal pane of its split, or a new terminal split
 * below it (with `initialInput` typed once it connects). Returns the terminal and whether it
 * ran already, or `null` when no terminal can be opened there.
 */
export function editorTerminal(
  id: string,
  initialInput?: string,
): { id: string; existing: boolean } | null {
  const s = useApp.getState();
  const tab = s.tabs.find((t) => t.id === id);
  if (tab?.kind !== 'editor') return null;
  const ws = s.tabs.find((t) => t.id === tab.workspace);
  const near = ws?.kind === 'workspace' ? splitTerminal(ws, s.tabs) : null;
  if (near) return { id: near.id, existing: true };
  if (ws?.kind === 'workspace' && ws.panes.length >= MAX_PANES) {
    toast.info(i18n.t('panes.full', { count: MAX_PANES }));
    return null;
  }
  const folder = folderOf(tab);
  const term = folder ? terminalTabAt(folder.source, folder.path) : localTerminalTab();
  if (!term) {
    toast.info(i18n.t('editor.noTerminalHere'));
    return null;
  }
  // A remote terminal changes to the folder first (its initial input).
  const input = [term.initialInput, initialInput].filter(Boolean).join('');
  const pane = { ...term, initialInput: input || undefined };
  if (!s.splitPane(id, 'bottom', pane, newId())) return null;
  // The editor keeps the keyboard until asked otherwise.
  const split = useApp.getState().tabs.find((t) => t.id === pane.id);
  if (split?.kind === 'terminal' && split.workspace) s.updateTab(split.workspace, { focused: id });
  return { id: pane.id, existing: false };
}

/** Gives the keyboard to terminal pane `id` (once it has started). */
export function focusTerminalPane(id: string): void {
  const s = useApp.getState();
  const tab = s.tabs.find((t) => t.id === id);
  if (tab?.kind !== 'terminal') return;
  if (tab.workspace) s.focusPane(tab.workspace, id);
  focusWhenStarted(id, focusRequest(), 30);
}

/**
 * Focuses terminal `id` once it has started, unless the user went elsewhere meanwhile (see
 * [`mayStillFocus`]).
 */
function focusWhenStarted(id: string, req: FocusRequest, tries: number): void {
  if (!mayStillFocus(id, req)) return;
  if (terminalRegistry.get(id)) focusPaneElement(id);
  else if (tries > 0) setTimeout(() => focusWhenStarted(id, req, tries - 1), 100);
}

/** Ctrl+` in an editor: to the terminal beside it, opening one if there is none. */
export function toggleEditorTerminal(id: string): void {
  const term = editorTerminal(id);
  if (term) focusTerminalPane(term.id);
}
