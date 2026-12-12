// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * "Reopen closed": what is remembered of a pane as it closes (the folder a local shell or a
 * file explorer is in by then), and the Undo offered right after closing a tab or pane.
 * The history itself is in the app store (`ClosedItem`).
 */
import { toast } from 'sonner';

import i18n from '@/lib/i18n';
import {
  closedKey,
  closedTitle,
  setCloseRecorder,
  useApp,
  type ClosedItem,
  type PaneTab,
} from '@/stores/app';

import { dirOn, useShownDirs } from '../sftp/store';
import { terminalCwd } from '../terminal/cwdStore';
import { terminalRegistry } from '../terminal/registry';

/** How long the Undo of a close is offered. */
export const UNDO_MS = 6000;

/** The toast offering to undo the last close (one at a time: a newer close replaces it). */
const UNDO_TOAST = 'reopen-closed';

/** What the Undo toast shown last brings back. */
let offered: string[] = [];

/** What to remember of a pane as it closes: where it is now. */
export function recordClosing(tab: PaneTab): PaneTab {
  // A local shell starts again in the folder it was in (one on a host connects anew, at the
  // host's home folder, as a reopened tab does on start).
  if (tab.kind === 'terminal' && tab.protocol === 'local') {
    const cwd = terminalCwd(tab, undefined, () => terminalRegistry.get(tab.id)?.cwd() ?? null);
    return cwd ? { ...tab, cwd } : tab;
  }
  if (tab.kind === 'explorer') {
    const path = dirOn(tab.place, useShownDirs.getState().dirs[tab.id]);
    return { ...tab, place: { ...tab.place, path } };
  }
  return tab;
}

/** Lets the store remember where closing panes are (mount once, with the tabs). */
export function watchClosed(): () => void {
  setCloseRecorder(recordClosing);
  return () => setCloseRecorder((tab) => tab);
}

/** The keys of the closed items remembered now. */
export function closedKeys(): Set<string> {
  return new Set(useApp.getState().closedTabs.map(closedKey));
}

/**
 * Reopens closed item `key` (default: the newest) where it was. The Undo toast goes once what
 * it offers is back.
 */
export function reopenClosed(key?: string): boolean {
  const s = useApp.getState();
  const item = key ? s.closedTabs.find((c) => closedKey(c) === key) : s.closedTabs.at(-1);
  if (!item || !s.reopenClosed(closedKey(item))) return false;
  offered = offered.filter((k) => k !== closedKey(item));
  if (offered.length === 0) toast.dismiss(UNDO_TOAST);
  return true;
}

/** What the Undo toast says was closed. */
function closedMessage(items: ClosedItem[]): string {
  const [only] = items;
  if (items.length !== 1 || !only) return i18n.t('tabs.closedMany', { count: items.length });
  const title = closedTitle(only);
  if (only.kind === 'pane') return i18n.t('tabs.closedPane', { title });
  if (only.kind === 'split') return i18n.t('tabs.closedSplit', { title });
  return i18n.t('tabs.closedTab', { title });
}

/**
 * After the user closed tabs or panes: offers to undo it, for a moment, if anything was
 * remembered that `before` (the keys remembered until then, see `closedKeys`) did not have.
 */
export function offerUndo(before: Set<string>): void {
  const added = useApp.getState().closedTabs.filter((c) => !before.has(closedKey(c)));
  if (added.length === 0) return;
  // Newest first, as the shortcut would bring them back.
  const keys = added.map(closedKey).reverse();
  offered = keys;
  toast(closedMessage(added), {
    id: UNDO_TOAST,
    duration: UNDO_MS,
    action: {
      label: i18n.t('tabs.undo'),
      onClick: () => {
        for (const key of keys) reopenClosed(key);
      },
    },
  });
}
