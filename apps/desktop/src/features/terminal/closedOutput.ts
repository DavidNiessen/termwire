// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The output of closed terminals that "Reopen closed" remembers: with "Keep their output" on,
 * a terminal brought back shows the blocks it had above its new session, as a terminal
 * reopened on start does (see `savedLog.ts`). Kept in memory only, never written anywhere, for
 * as long as the closed terminal is remembered (locking the vault forgets it), at most
 * `MAX_KEPT` terminals of `MAX_LINES` lines each.
 */
import { useApp } from '@/stores/app';

import type { SavedLog } from './savedLog';

/** The most closed terminals whose output is kept (the most recently closed). */
export const MAX_KEPT = 20;

const kept = new Map<string, SavedLog>();
let unsubscribe: (() => void) | null = null;

/**
 * The terminals the output is still wanted for: those "Reopen closed" remembers, and those
 * reopened that have not shown it yet (a tab's `log` names the terminal it came from).
 */
function wanted(): Set<string> {
  const { closedTabs, tabs } = useApp.getState();
  const ids = new Set<string>();
  for (const c of closedTabs) {
    for (const p of c.kind === 'split' ? c.panes : [c.tab]) {
      if (p.kind === 'terminal') ids.add(p.id);
    }
  }
  for (const t of tabs) if (t.kind === 'terminal' && t.log) ids.add(t.log);
  return ids;
}

function prune(): void {
  const ids = wanted();
  for (const id of kept.keys()) if (!ids.has(id)) kept.delete(id);
  if (kept.size === 0) {
    unsubscribe?.();
    unsubscribe = null;
  }
}

/** Keeps the output of closed terminal `id`, if "Reopen closed" remembers it. */
export function keepClosedOutput(id: string, log: SavedLog): void {
  if (log.cards.length === 0 || !wanted().has(id)) return;
  kept.delete(id);
  kept.set(id, log);
  for (const oldest of kept.keys()) {
    if (kept.size <= MAX_KEPT) break;
    kept.delete(oldest);
  }
  // Forgotten once nothing wants it any more (the history moved on, the vault locked).
  unsubscribe ??= useApp.subscribe((s, prev) => {
    if (s.closedTabs !== prev.closedTabs || s.tabs !== prev.tabs) prune();
  });
}

/** Takes the output kept for closed terminal `id`, if any (it is then forgotten). */
export function takeClosedOutput(id: string): SavedLog | undefined {
  const log = kept.get(id);
  kept.delete(id);
  if (kept.size === 0) prune();
  return log;
}
