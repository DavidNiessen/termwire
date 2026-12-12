// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * How many background blocks run in each terminal (see `jobs.ts`), for the marks on its tab and
 * pane header: the pinned rows show them only in the terminal itself.
 */
import { create } from 'zustand';

import type { Tab } from '@/stores/app';

interface RunningJobsStore {
  /** By terminal tab; a terminal with none is left out. */
  byTab: Readonly<Record<string, number>>;
  set: (tabId: string, count: number) => void;
}

export const useRunningJobs = create<RunningJobsStore>()((set) => ({
  byTab: {},
  set: (tabId, count) =>
    set((s) => {
      if ((s.byTab[tabId] ?? 0) === count) return s;
      const others = Object.entries(s.byTab).filter(([id]) => id !== tabId);
      return { byTab: Object.fromEntries(count > 0 ? [...others, [tabId, count]] : others) };
    }),
}));

/** How many run in a tab: a terminal's, or those of the terminals of a split together. */
export function runningJobsOf(tab: Tab, byTab: Readonly<Record<string, number>>): number {
  if (tab.kind === 'terminal') return byTab[tab.id] ?? 0;
  if (tab.kind !== 'workspace') return 0;
  return tab.panes.reduce((n, id) => n + (byTab[id] ?? 0), 0);
}
