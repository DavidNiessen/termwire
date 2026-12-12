// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Opens the terminals `tw run` and an agent's `run_in_terminal` ask for (`agent://run-terminal`,
 * after the user allowed it), and closes the ones `tw close` / `close_terminal` name
 * (`agent://close-terminal`). The core types the command once the new shell's prompt shows.
 */
import { newId, type RunTerminalRequest } from '@/lib/ipc';
import { cloneTerminal, useApp, type Tab, type TerminalTab } from '@/stores/app';

import { terminalRegistry } from '../terminal/registry';
import { localTerminalTab } from '../terminal/tabActions';
import { focusPaneSoon } from '../workspaces/paneFocus';
import type { Side } from '../workspaces/paneTree';

/** The tab bar side of a `tw run --split` direction. */
export function splitSide(split: string | null | undefined): Side | null {
  switch (split) {
    case 'right':
      return 'right';
    case 'left':
      return 'left';
    case 'up':
      return 'top';
    case 'down':
      return 'bottom';
    default:
      return null;
  }
}

/** The terminal tab or pane of session `sessionId`, if one shows it. */
export function terminalOf(tabs: Tab[], sessionId: string): TerminalTab | null {
  const tab = tabs.find((t) => t.kind === 'terminal' && t.sessionId === sessionId);
  return tab?.kind === 'terminal' ? tab : null;
}

/**
 * The new terminal for `req` (not opened yet): like its anchor (the same host, or a local
 * shell with the same profile), a saved host, or a local shell; titled with the label.
 * `null` if the anchor is no longer open.
 */
export function runTerminalTab(
  req: RunTerminalRequest,
  tabs: Tab[],
  host: (hostId: string) => TerminalTab | null,
): TerminalTab | null {
  let tab: TerminalTab | null;
  if (req.anchor) {
    const anchor = terminalOf(tabs, req.anchor);
    if (!anchor) return null;
    const cwd = anchor.protocol === 'local' ? (req.cwd ?? localCwd(anchor)) : undefined;
    tab = cloneTerminal(anchor, newId(), cwd);
    // The copy is a new terminal: its name is the label (or its host's), not the anchor's.
    if (anchor.customTitle) tab = { ...tab, customTitle: undefined };
  } else if (req.hostId) {
    tab = host(req.hostId);
  } else {
    tab = localTerminalTab(req.cwd ?? undefined);
  }
  if (!tab) return null;
  const label = req.label?.trim();
  return {
    ...tab,
    ...(label ? { title: label, customTitle: true } : {}),
    control: req.requestId,
  };
}

function localCwd(tab: TerminalTab): string | undefined {
  return terminalRegistry.get(tab.id)?.cwd() ?? tab.cwd;
}

/**
 * Opens terminal `tab` for `req`: in a split next to its anchor (or a tab of its own when the
 * split is full), else as a new tab. Without `focus`, the tab and pane the user was in stay
 * active.
 */
export function openRunTerminal(req: RunTerminalRequest, tab: TerminalTab): void {
  const s = useApp.getState();
  const before = s.activeTab;
  const side = splitSide(req.split);
  const anchor = req.anchor ? terminalOf(s.tabs, req.anchor) : null;
  const split = side && anchor ? s.splitPane(anchor.id, side, tab, newId()) : null;
  if (!split) s.openTab(tab);
  if (req.focus) {
    focusPaneSoon(tab.id, 50);
    return;
  }
  // Give back the tab (and pane) that was active. Splitting a plain tab turned it into a
  // split tab: that one is active now, with the anchor focused as before.
  const after = useApp.getState();
  const placed = after.tabs.find((t) => t.id === tab.id);
  const ws = placed?.kind === 'terminal' ? placed.workspace : undefined;
  if (ws && anchor) after.updateTab(ws, { focused: anchor.id });
  const wasAnchor = before === anchor?.id && !anchor.workspace;
  after.activate(wasAnchor && ws ? ws : before);
}

/** Closes the tab or pane of session `sessionId` (no question: the user allowed it). */
export function closeRunTerminal(sessionId: string): boolean {
  const s = useApp.getState();
  const tab = terminalOf(s.tabs, sessionId);
  if (!tab) return false;
  if (tab.workspace) s.closePane(tab.workspace, tab.id);
  else s.closeTab(tab.id);
  return true;
}
