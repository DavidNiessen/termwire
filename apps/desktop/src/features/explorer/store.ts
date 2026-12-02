// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The project explorer beside terminals and editors (as Warp's): whether it is open, its width
 * and view (files, search, source control, problems, outline), a folder it was pointed at
 * (`tw files DIR`, going up) instead of the terminal's working directory, and a file to reveal.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import type { FsSource } from '@/lib/ipc';
import type { FileRef } from '@/stores/app';

export type ExplorerView = 'files' | 'search' | 'git' | 'problems' | 'outline';

export const EXPLORER_VIEWS: ExplorerView[] = ['files', 'search', 'git', 'problems', 'outline'];

export const EXPLORER_MIN_WIDTH = 200;
export const EXPLORER_MAX_WIDTH = 600;

/** `width` as a width the explorer may have (whole pixels within the limits). */
export function clampExplorerWidth(width: number): number {
  return Math.round(Math.max(EXPLORER_MIN_WIDTH, Math.min(EXPLORER_MAX_WIDTH, width)));
}

/** A folder shown instead of the terminal's working directory, until it changes directory. */
export interface PinnedRoot {
  /** The terminal (or, with no terminal, the editor pane) it was chosen for. */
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
  /** A file to show in the tree (its folders expanded, the file selected). */
  reveal: FileRef | null;
  /** Bumped to move the keyboard into the panel (after it opens from a shortcut). */
  focusNonce: number;
  setOpen: (open: boolean, focus?: boolean) => void;
  toggle: (focus?: boolean) => void;
  setWidth: (width: number) => void;
  setView: (view: ExplorerView) => void;
  setShowHidden: (on: boolean) => void;
  pin: (root: PinnedRoot | null) => void;
  /** Opens the panel on view `view` (with the keyboard in it when `focus`). */
  show: (view: ExplorerView, focus?: boolean) => void;
  setReveal: (ref: FileRef | null) => void;
}

export const useExplorer = create<ExplorerState>()(
  persist(
    (set, get) => ({
      open: false,
      width: 280,
      view: 'files',
      showHidden: false,
      pinned: null,
      reveal: null,
      focusNonce: 0,
      setOpen: (open, focus = false) =>
        set((s) => ({ open, focusNonce: open && focus ? s.focusNonce + 1 : s.focusNonce })),
      toggle: (focus = false) => get().setOpen(!get().open, focus),
      setWidth: (width) => set({ width: clampExplorerWidth(width) }),
      setView: (view) => set({ view }),
      show: (view, focus = false) =>
        set((s) => ({ open: true, view, focusNonce: focus ? s.focusNonce + 1 : s.focusNonce })),
      setReveal: (reveal) => set({ reveal }),
      setShowHidden: (showHidden) => set({ showHidden }),
      pin: (pinned) => set({ pinned }),
    }),
    {
      name: 'termwire-explorer',
      version: 2,
      // Version 1 knew only the files and search views.
      migrate: (persisted) => {
        const s = persisted as Partial<ExplorerState>;
        const view = s.view && EXPLORER_VIEWS.includes(s.view) ? s.view : 'files';
        return {
          open: s.open ?? false,
          width: s.width ?? 280,
          showHidden: s.showHidden ?? false,
          view,
        };
      },
      // View preferences only: never the folder (it may be on a host).
      partialize: (s) => ({ open: s.open, width: s.width, view: s.view, showHidden: s.showHidden }),
    },
  ),
);
