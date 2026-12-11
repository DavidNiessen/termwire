// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The widths of the side columns the user can resize by their edge (see `ResizablePanel`): the
 * host inspector, the terminal side panel and the settings sections. Kept between sessions,
 * on this device only (the project explorer keeps its own, in features/explorer/store).
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { uiStorage } from '@/lib/windowKind';

export type PanelId = 'inspector' | 'sidePanel' | 'settingsNav';

export interface PanelLimits {
  min: number;
  max: number;
  /** The width it starts at, and goes back to on a double-click of its edge. */
  initial: number;
}

export const PANEL_LIMITS: Record<PanelId, PanelLimits> = {
  inspector: { min: 320, max: 640, initial: 380 },
  sidePanel: { min: 260, max: 600, initial: 320 },
  settingsNav: { min: 200, max: 320, initial: 224 },
};

/** `width` as a width a panel with `limits` may have (whole pixels within the limits). */
export function clampWidth(width: number, limits: Pick<PanelLimits, 'min' | 'max'>): number {
  if (!Number.isFinite(width)) return limits.min;
  return Math.round(Math.max(limits.min, Math.min(limits.max, width)));
}

interface PanelWidthsState {
  /** Only the panels the user resized; the others are at their initial width. */
  widths: Partial<Record<PanelId, number>>;
  setWidth: (id: PanelId, width: number) => void;
}

export const usePanelWidths = create<PanelWidthsState>()(
  persist(
    (set) => ({
      widths: {},
      setWidth: (id, width) =>
        set((s) => ({ widths: { ...s.widths, [id]: clampWidth(width, PANEL_LIMITS[id]) } })),
    }),
    {
      name: 'termwire-panels',
      storage: uiStorage<Pick<PanelWidthsState, 'widths'>>(),
      version: 1,
      partialize: (s) => ({ widths: s.widths }),
      // A width from a file edited by hand, or from limits that have changed since, is brought
      // within the limits; anything that is not a width is dropped.
      merge: (persisted, current) => {
        const stored = (persisted as Partial<PanelWidthsState> | undefined)?.widths ?? {};
        const widths: Partial<Record<PanelId, number>> = {};
        for (const id of Object.keys(PANEL_LIMITS) as PanelId[]) {
          const w = stored[id];
          if (typeof w === 'number' && Number.isFinite(w)) {
            widths[id] = clampWidth(w, PANEL_LIMITS[id]);
          }
        }
        return { ...current, widths };
      },
    },
  ),
);

/** Panel `id`'s width. */
export function usePanelWidth(id: PanelId): number {
  return usePanelWidths((s) => s.widths[id] ?? PANEL_LIMITS[id].initial);
}
