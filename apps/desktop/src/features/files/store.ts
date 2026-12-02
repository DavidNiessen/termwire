// SPDX-License-Identifier: GPL-3.0-or-later
/** State of the Files tab: which source and folder it shows. */
import { create } from 'zustand';

import type { FsSource } from '@/lib/ipc';

interface FilesState {
  source: FsSource;
  /** The folder shown; `null`: the source's home folder. */
  path: string | null;
  /** Shows folder `path` of `source`. */
  show: (source: FsSource, path: string | null) => void;
}

export const useFilesStore = create<FilesState>()((set) => ({
  source: { type: 'local' },
  path: null,
  show: (source, path) => set({ source, path }),
}));
