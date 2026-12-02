// SPDX-License-Identifier: GPL-3.0-or-later
/** State of the Files tab: which source and folder it shows, how, and where it has been. */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import type { FsSource } from '@/lib/ipc';

export type FilesView = 'list' | 'grid';

interface Place {
  source: FsSource;
  path: string | null;
}

interface FilesState extends Place {
  view: FilesView;
  showHidden: boolean;
  /** The quick-look pane is open. */
  quickLook: boolean;
  back: Place[];
  forward: Place[];
  /** Shows folder `path` of `source` (remembering where it was for Back). */
  show: (source: FsSource, path: string | null) => void;
  goBack: () => void;
  goForward: () => void;
  setView: (v: FilesView) => void;
  setShowHidden: (on: boolean) => void;
  setQuickLook: (on: boolean) => void;
}

const same = (a: Place, b: Place) =>
  JSON.stringify(a.source) === JSON.stringify(b.source) && a.path === b.path;

export const useFilesStore = create<FilesState>()(
  persist(
    (set, get) => ({
      source: { type: 'local' },
      path: null,
      view: 'list',
      showHidden: false,
      quickLook: true,
      back: [],
      forward: [],
      show: (source, path) => {
        const here = { source: get().source, path: get().path };
        if (same(here, { source, path })) return;
        set((s) => ({ source, path, back: [...s.back, here].slice(-50), forward: [] }));
      },
      goBack: () => {
        const s = get();
        const prev = s.back[s.back.length - 1];
        if (!prev) return;
        set({
          ...prev,
          back: s.back.slice(0, -1),
          forward: [{ source: s.source, path: s.path }, ...s.forward],
        });
      },
      goForward: () => {
        const s = get();
        const next = s.forward[0];
        if (!next) return;
        set({
          ...next,
          forward: s.forward.slice(1),
          back: [...s.back, { source: s.source, path: s.path }],
        });
      },
      setView: (view) => set({ view }),
      setShowHidden: (showHidden) => set({ showHidden }),
      setQuickLook: (quickLook) => set({ quickLook }),
    }),
    {
      name: 'termwire:files',
      // View preferences only: where the tab was (hosts, paths) is not kept on disk.
      partialize: (s) => ({ view: s.view, showHidden: s.showHidden, quickLook: s.quickLook }),
    },
  ),
);
