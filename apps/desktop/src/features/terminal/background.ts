// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Background terminals (desktop): local terminals that run in the session host and keep running
 * while Termwire is closed or the vault is locked (see `docs/guide/terminal.md`). Settings →
 * General lists them, to attach to one in a tab or end it.
 */
import type { BackgroundTerminal_Serialize as BackgroundTerminal } from '@/lib/ipc/bindings';
import type { Tab, TerminalTab } from '@/stores/app';

import { localTerminalTab } from './tabActions';

export type { BackgroundTerminal };

/** What a background terminal is called: what runs in it, its title, or its profile's name. */
export function backgroundName(b: BackgroundTerminal): string {
  const names = [b.running, b.title, b.label, b.shell];
  return names.map((n) => n?.trim() ?? '').find((n) => n !== '') ?? '';
}

/** The newest first; those of an earlier version's host after this version's. */
export function sortBackground(list: BackgroundTerminal[]): BackgroundTerminal[] {
  return [...list].sort(
    (a, b) => Number(a.older) - Number(b.older) || (b.startedAt ?? 0) - (a.startedAt ?? 0),
  );
}

/** The tab that shows background terminal `id`, if one does. */
export function tabShowing(tabs: Tab[], id: string): TerminalTab | null {
  for (const t of tabs) {
    if (t.kind === 'terminal' && t.protocol === 'local' && t.hosted === id) return t;
  }
  return null;
}

/** A new tab that attaches to background terminal `b`. */
export function attachTab(b: BackgroundTerminal): TerminalTab {
  const tab = localTerminalTab(b.cwd ?? undefined, b.profileId ?? undefined);
  return { ...tab, title: b.label.trim() || tab.title, hosted: b.id };
}
