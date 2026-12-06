// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Keyboard focus in splits, whose panes are terminals, file explorers and editors; the terminal
 * that a split's terminal tools (project explorer, side panel) follow while another pane is
 * focused, and the editor pane that files open in.
 */
import {
  useApp,
  type EditorTab,
  type Tab,
  type TerminalTab,
  type WorkspaceTab,
} from '@/stores/app';

import { terminalRegistry } from '../terminal/registry';

/**
 * Gives the keyboard to pane (or tab) `id`: its terminal, an editor's text, or a file
 * explorer's file list (unless something in that pane has it already, e.g. its filter box
 * after a click).
 */
export function focusPaneElement(id: string): void {
  const term = terminalRegistry.get(id);
  if (term) {
    term.focus();
    return;
  }
  const editor = document.querySelector<HTMLElement>(`[data-editor-pane="${CSS.escape(id)}"]`);
  if (editor) {
    if (editor.contains(document.activeElement)) return;
    const text = editor.querySelector<HTMLElement>(
      '.monaco-editor .native-edit-context, .monaco-editor textarea.inputarea',
    );
    (text ?? editor).focus({ preventScroll: true });
    return;
  }
  const pane = document.querySelector<HTMLElement>(`[data-explorer-pane="${CSS.escape(id)}"]`);
  if (!pane || pane.contains(document.activeElement)) return;
  pane.querySelector<HTMLElement>('[role="listbox"]')?.focus({ preventScroll: true });
}

/** Keys pressed and pointers put down so far: what the user did, as opposed to the app. */
let inputs = 0;
if (typeof window !== 'undefined') {
  const count = () => {
    inputs++;
  };
  window.addEventListener('keydown', count, { capture: true });
  window.addEventListener('pointerdown', count, { capture: true });
}

/** Where the keyboard was when a pane asked for it, and what the user had done by then. */
export interface FocusRequest {
  before: Element | null;
  inputs: number;
}

/** A request for the keyboard, made now. */
export function focusRequest(): FocusRequest {
  return { before: document.activeElement, inputs };
}

/** Whether pane (or tab) `id` is the one the user is in: the active tab, or its focused pane. */
export function isCurrentPane(id: string): boolean {
  const { tabs, activeTab } = useApp.getState();
  return focusedPane(tabs, activeTab)?.id === id;
}

/**
 * Whether pane (or tab) `id` may still take the keyboard it asked for with `req`: it is still
 * the pane the user is in, and the user has not taken the keyboard elsewhere since (a key that
 * moved to another pane or panel, a click into a field). Focus that moved with no key or click
 * (a menu giving it back to its trigger, a dialog that closed) is no such move.
 */
export function mayStillFocus(id: string, req: FocusRequest): boolean {
  if (!isCurrentPane(id)) return false;
  const now = document.activeElement;
  if (now === req.before || inputs === req.inputs) return true;
  if (!now || now === document.body || !now.isConnected) return true;
  const sel = CSS.escape(id);
  return Boolean(now.closest(`[data-editor-pane="${sel}"], [data-explorer-pane="${sel}"]`));
}

/**
 * Gives pane (or tab) `id` the keyboard after `ms` (once a menu that closed has returned focus
 * to its trigger), or else on the next frame, unless by then the user went elsewhere (see
 * [`mayStillFocus`]): a key that moved to another pane or panel meanwhile wins over a focus
 * asked for before it.
 */
export function focusPaneSoon(id: string, ms?: number): void {
  const req = focusRequest();
  const focus = () => {
    if (mayStillFocus(id, req)) focusPaneElement(id);
  };
  if (ms === undefined) requestAnimationFrame(focus);
  else setTimeout(focus, ms);
}

/** Marks pane `id` as the focused pane of its split (it got the keyboard on its own). */
export function markPaneFocused(id: string): void {
  const s = useApp.getState();
  const tab = s.tabs.find((t) => t.id === id);
  if (tab && 'workspace' in tab && tab.workspace) s.focusPane(tab.workspace, id);
}

/** The terminal pane of each split that last had the focus. */
const lastTerminal = new Map<string, string>();
/** The editor pane of each split that last had the focus. */
const lastEditor = new Map<string, string>();

useApp.subscribe((s, prev) => {
  if (s.tabs === prev.tabs) return;
  for (const ws of s.tabs) {
    if (ws.kind !== 'workspace' || !ws.focused) continue;
    const id = ws.focused;
    const kind = s.tabs.find((t) => t.id === id)?.kind;
    if (kind === 'terminal') lastTerminal.set(ws.id, id);
    else if (kind === 'editor') lastEditor.set(ws.id, id);
  }
});

function paneOf<K extends Tab['kind']>(
  ws: WorkspaceTab,
  tabs: Tab[],
  kind: K,
  id: string | null | undefined,
): Extract<Tab, { kind: K }> | null {
  const t = id && ws.panes.includes(id) ? tabs.find((x) => x.id === id) : undefined;
  return t?.kind === kind ? (t as Extract<Tab, { kind: K }>) : null;
}

/**
 * The terminal of split `ws` that its terminal tools follow: the focused pane if it is one,
 * else the terminal pane focused last, else its first terminal pane.
 */
export function splitTerminal(ws: WorkspaceTab, tabs: Tab[]): TerminalTab | null {
  return (
    paneOf(ws, tabs, 'terminal', ws.focused) ??
    paneOf(ws, tabs, 'terminal', lastTerminal.get(ws.id)) ??
    ws.panes.map((id) => paneOf(ws, tabs, 'terminal', id)).find((t) => t !== null) ??
    null
  );
}

/**
 * The editor pane of split `ws` that files open in: the focused pane if it is one, else the
 * editor pane focused last, else its first editor pane.
 */
export function splitEditor(ws: WorkspaceTab, tabs: Tab[]): EditorTab | null {
  return (
    paneOf(ws, tabs, 'editor', ws.focused) ??
    paneOf(ws, tabs, 'editor', lastEditor.get(ws.id)) ??
    ws.panes.map((id) => paneOf(ws, tabs, 'editor', id)).find((t) => t !== null) ??
    null
  );
}

/** The terminal tab `tab` stands for: itself, or the terminal a split follows. */
export function terminalOfTab(tab: Tab | undefined, tabs: Tab[]): TerminalTab | null {
  if (tab?.kind === 'terminal') return tab;
  return tab?.kind === 'workspace' ? splitTerminal(tab, tabs) : null;
}

/** The editor pane tab `tab` stands for: itself, or the editor pane a split follows. */
export function editorOfTab(tab: Tab | undefined, tabs: Tab[]): EditorTab | null {
  if (tab?.kind === 'editor') return tab;
  return tab?.kind === 'workspace' ? splitEditor(tab, tabs) : null;
}

/** The pane the user is in: the active tab's focused pane, or the active tab itself. */
export function focusedPane(tabs: Tab[], activeTab: string): Tab | null {
  const tab = tabs.find((t) => t.id === activeTab);
  if (tab?.kind !== 'workspace') return tab ?? null;
  return tabs.find((t) => t.id === (tab.focused ?? tab.panes[0])) ?? null;
}
