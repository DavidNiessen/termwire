// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The file explorer beside the terminal (as Warp's project explorer): whether it is open, its
 * width and view (files or search), and a folder it was pointed at (`tw files DIR`, going up)
 * instead of the terminal's working directory.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import type { FsSource } from '@/lib/ipc';

export type ExplorerView = 'files' | 'search';

export const EXPLORER_MIN_WIDTH = 200;
export const EXPLORER_MAX_WIDTH = 600;

/** A folder shown instead of the terminal's working directory, until it changes directory. */
export interface PinnedRoot {
  /** The terminal it was chosen for. */
  terminal: string;
  /** The terminal's working directory then (a `cd` elsewhere follows the terminal again). */
  cwd: string | null;
  source: FsSource;
  path: string;
}

interface ExplorerState {
  open: boolean;
  width: number;
  view: ExplorerView;
  showHidden: boolean;
  pinned: PinnedRoot | null;
  /** Bumped to move the keyboard into the panel (after it opens from a shortcut). */
  focusNonce: number;
  setOpen: (open: boolean, focus?: boolean) => void;
  toggle: (focus?: boolean) => void;
  setWidth: (width: number) => void;
  setView: (view: ExplorerView) => void;
  setShowHidden: (on: boolean) => void;
  pin: (root: PinnedRoot | null) => void;
}

export const useExplorer = create<ExplorerState>()(
  persist(
    (set, get) => ({
      open: false,
      width: 280,
      view: 'files',
      showHidden: false,
      pinned: null,
      focusNonce: 0,
      setOpen: (open, focus = false) =>
        set((s) => ({ open, focusNonce: open && focus ? s.focusNonce + 1 : s.focusNonce })),
      toggle: (focus = false) => get().setOpen(!get().open, focus),
      setWidth: (width) =>
        set({
          width: Math.round(Math.max(EXPLORER_MIN_WIDTH, Math.min(EXPLORER_MAX_WIDTH, width))),
        }),
      setView: (view) => set({ view }),
      setShowHidden: (showHidden) => set({ showHidden }),
      pin: (pinned) => set({ pinned }),
    }),
    {
      name: 'termwire-explorer',
      version: 1,
      // View preferences only: never the folder (it may be on a host).
      partialize: (s) => ({ open: s.open, width: s.width, view: s.view, showHidden: s.showHidden }),
    },
  ),
);
