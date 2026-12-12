// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The project explorer beside terminals and editors: whether it is open, its width
 * and view (files, source control, problems, outline, usages), what its search field (above the files)
 * holds, a folder it was pointed at (`tw files DIR`, going up) instead of the terminal's working
 * directory, and a file to reveal.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import type { FsSource } from '@/lib/ipc';
import { clampWidth, type PanelLimits } from '@/stores/panelWidths';
import type { FileRef } from '@/stores/app';
import { uiStorage } from '@/lib/windowKind';

export type ExplorerView = 'files' | 'git' | 'problems' | 'outline' | 'usages';

export const EXPLORER_VIEWS: ExplorerView[] = ['files', 'git', 'problems', 'outline', 'usages'];

/** How wide the explorer beside terminals and editors may be, and starts. */
export const EXPLORER_LIMITS: PanelLimits = { min: 200, max: 600, initial: 280 };

/** `width` as a width the explorer may have (whole pixels within the limits). */
export function clampExplorerWidth(width: number): number {
  return clampWidth(width, EXPLORER_LIMITS);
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
  pinned: PinnedRoot | null;
  /** A file to show in the tree (its folders expanded, the file selected). */
  reveal: FileRef | null;
  /** Bumped to move the keyboard into the panel (after it opens from a shortcut). */
  focusNonce: number;
  /** Where the keyboard goes then: the search field (find in files) rather than the tree. */
  focusSearch: boolean;
  /** The search field of the files view (results replace the tree while it has text). */
  query: string;
  /** Whether the replace field shows under the search field (for this run only). */
  replaceOpen: boolean;
  /** What the replace field holds. */
  replacement: string;
  setOpen: (open: boolean, focus?: boolean) => void;
  toggle: (focus?: boolean) => void;
  setWidth: (width: number) => void;
  setView: (view: ExplorerView) => void;
  pin: (root: PinnedRoot | null) => void;
  /** Opens the panel on view `view` (with the keyboard in it when `focus`). */
  show: (view: ExplorerView, focus?: boolean) => void;
  setReveal: (ref: FileRef | null) => void;
  setQuery: (query: string) => void;
  setReplaceOpen: (open: boolean) => void;
  setReplacement: (replacement: string) => void;
  /** Opens the panel on the files view with the keyboard in its search field. */
  findInFiles: () => void;
}

export const useExplorer = create<ExplorerState>()(
  persist(
    (set, get) => ({
      open: false,
      width: EXPLORER_LIMITS.initial,
      view: 'files',
      pinned: null,
      reveal: null,
      focusNonce: 0,
      focusSearch: false,
      query: '',
      replaceOpen: false,
      replacement: '',
      setOpen: (open, focus = false) =>
        set((s) =>
          open && focus
            ? { open, focusNonce: s.focusNonce + 1, focusSearch: false }
            : { open, focusNonce: s.focusNonce },
        ),
      toggle: (focus = false) => get().setOpen(!get().open, focus),
      setWidth: (width) => set({ width: clampExplorerWidth(width) }),
      setView: (view) => set({ view }),
      show: (view, focus = false) =>
        set((s) =>
          focus
            ? { open: true, view, focusNonce: s.focusNonce + 1, focusSearch: false }
            : { open: true, view },
        ),
      findInFiles: () =>
        set((s) => ({
          open: true,
          view: 'files',
          focusNonce: s.focusNonce + 1,
          focusSearch: true,
        })),
      setQuery: (query) => set({ query }),
      setReplaceOpen: (replaceOpen) => set({ replaceOpen }),
      setReplacement: (replacement) => set({ replacement }),
      setReveal: (reveal) => set({ reveal }),
      pin: (pinned) => set({ pinned }),
    }),
    {
      name: 'termwire-explorer',
      storage: uiStorage<Pick<ExplorerState, 'open' | 'width' | 'view'>>(),
      version: 3,
      // Version 1 knew only the files and search views; up to version 2 search was a view of
      // its own (now the field above the files) and hidden files had a toggle here (now a
      // setting, Settings → Editor → Files), dropped.
      migrate: (persisted) => {
        const s = persisted as Partial<ExplorerState>;
        const view = s.view && EXPLORER_VIEWS.includes(s.view) ? s.view : 'files';
        return {
          open: s.open ?? false,
          width: clampExplorerWidth(s.width ?? EXPLORER_LIMITS.initial),
          view,
        };
      },
      // View preferences only: never the folder (it may be on a host).
      partialize: (s) => ({ open: s.open, width: s.width, view: s.view }),
    },
  ),
);
