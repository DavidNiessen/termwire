// SPDX-License-Identifier: GPL-3.0-or-later
import { create } from 'zustand';

export type PaneSource =
  { kind: 'local'; path: string | null } | { kind: 'remote'; hostId: string; path: string | null };

interface SftpState {
  left: PaneSource;
  right: PaneSource | null;
  /** The directory each pane actually shows (its path, or the resolved home directory). */
  shown: { left: string | null; right: string | null };
  setPane: (side: 'left' | 'right', source: PaneSource | null) => void;
  setShown: (side: 'left' | 'right', path: string | null) => void;
}

export const useSftpStore = create<SftpState>()((set) => ({
  left: { kind: 'local', path: null },
  right: null,
  shown: { left: null, right: null },
  setPane: (side, source) => {
    // Until the pane lists the new location, only its explicit path is known.
    const shown = (s: SftpState) => ({ ...s.shown, [side]: source?.path ?? null });
    if (side === 'left' && source) set((s) => ({ left: source, shown: shown(s) }));
    else if (side === 'right') set((s) => ({ right: source, shown: shown(s) }));
  },
  setShown: (side, path) => set((s) => ({ shown: { ...s.shown, [side]: path } })),
}));
