// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Broadcast: what is typed into one terminal of a split goes to all its terminals. File
 * explorer and editor panes never take part (there is nothing to type into). It is offered
 * where a split has at least two terminals: the terminal panes' menus, the split's tab menu,
 * the command palette and its shortcut; while it is on, the terminals' headers say so (click to
 * stop), their outline turns red and so does the split's tab icon.
 */
import { useApp, type Tab, type WorkspaceTab } from '@/stores/app';

/** The terminal panes of split `ws`, in reading order. */
export function terminalPanes(ws: WorkspaceTab, tabs: Tab[]): string[] {
  return ws.panes.filter((id) => tabs.some((t) => t.id === id && t.kind === 'terminal'));
}

/** Whether split `ws` can broadcast: it has two terminals or more. */
export function canBroadcast(ws: WorkspaceTab, tabs: Tab[]): boolean {
  return terminalPanes(ws, tabs).length >= 2;
}

/** The terminals typing into terminal `paneId` reaches: all of its split's while broadcasting. */
export function broadcastTargets(paneId: string): string[] | null {
  const { tabs } = useApp.getState();
  const self = tabs.find((t) => t.id === paneId);
  const ws =
    self?.kind === 'terminal' && self.workspace
      ? tabs.find((t) => t.id === self.workspace)
      : undefined;
  return ws?.kind === 'workspace' && ws.broadcast ? terminalPanes(ws, tabs) : null;
}

/** Turns broadcast of split `wsId` on or off (`on` missing: toggles). */
export function setBroadcast(wsId: string, on?: boolean): void {
  const s = useApp.getState();
  const ws = s.tabs.find((t) => t.id === wsId);
  if (ws?.kind !== 'workspace') return;
  const next = on ?? !ws.broadcast;
  if (next && !canBroadcast(ws, s.tabs)) return;
  if (next !== ws.broadcast) s.updateTab(wsId, { broadcast: next });
}
