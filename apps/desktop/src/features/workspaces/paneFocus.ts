// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Keyboard focus in splits, whose panes are terminals or file explorers, and the terminal that
 * a split's terminal tools (project explorer, side panel) follow while a file explorer pane is
 * focused.
 */
import { useApp, type Tab, type TerminalTab, type WorkspaceTab } from '@/stores/app';

import { terminalRegistry } from '../terminal/registry';

/**
 * Gives the keyboard to pane (or tab) `id`: its terminal, or a file explorer's file list
 * (unless something in that explorer has it already, e.g. its filter box after a click).
 */
export function focusPaneElement(id: string): void {
  const term = terminalRegistry.get(id);
  if (term) {
    term.focus();
    return;
  }
  const pane = document.querySelector<HTMLElement>(`[data-explorer-pane="${CSS.escape(id)}"]`);
  if (!pane || pane.contains(document.activeElement)) return;
  pane.querySelector<HTMLElement>('[role="listbox"]')?.focus({ preventScroll: true });
}

/** The terminal pane of each split that last had the focus. */
const lastTerminal = new Map<string, string>();

useApp.subscribe((s, prev) => {
  if (s.tabs === prev.tabs) return;
  for (const ws of s.tabs) {
    if (ws.kind !== 'workspace' || !ws.focused) continue;
    const id = ws.focused;
    if (s.tabs.some((t) => t.id === id && t.kind === 'terminal')) lastTerminal.set(ws.id, id);
  }
});

/**
 * The terminal of split `ws` that its terminal tools follow: the focused pane if it is one,
 * else the terminal pane focused last, else its first terminal pane.
 */
export function splitTerminal(ws: WorkspaceTab, tabs: Tab[]): TerminalTab | null {
  const terminal = (id: string | null | undefined) => {
    const t = id && ws.panes.includes(id) ? tabs.find((x) => x.id === id) : undefined;
    return t?.kind === 'terminal' ? t : null;
  };
  return (
    terminal(ws.focused) ??
    terminal(lastTerminal.get(ws.id)) ??
    ws.panes.map(terminal).find((t) => t !== null) ??
    null
  );
}

/** The terminal tab `tab` stands for: itself, or the terminal a split follows. */
export function terminalOfTab(tab: Tab | undefined, tabs: Tab[]): TerminalTab | null {
  if (tab?.kind === 'terminal') return tab;
  return tab?.kind === 'workspace' ? splitTerminal(tab, tabs) : null;
}
