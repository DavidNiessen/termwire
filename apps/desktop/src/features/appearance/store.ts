// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Appearance state: which themes are active, the user's own themes, and motion preferences.
 *
 * The vault is the source of truth (documents `appearance` and `themes`, synced like other
 * settings; see appearance/sync.ts). This store mirrors them in localStorage so the theme is
 * there before the vault is unlocked: on the lock screen and at the first paint.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { DEFAULT_DARK, DEFAULT_LIGHT } from './builtins';
import { usesImage, type ThemeDef } from './model';
import {
  DEFAULT_PREFS,
  EMPTY_LIBRARY,
  cleanLibrary,
  cleanPrefs,
  legacyPrefs,
  type AppearancePrefs,
  type AssetMeta,
  type ThemeLibrary,
} from './prefs';
import { uiStorage } from '@/lib/windowKind';

export * from './prefs';

function initialPrefs(): AppearancePrefs {
  if (typeof localStorage === 'undefined') return DEFAULT_PREFS;
  return (
    legacyPrefs(localStorage.getItem('termwire:ui-legacy')) ??
    legacyPrefs(localStorage.getItem('termwire:ui')) ??
    DEFAULT_PREFS
  );
}

/** Writes a document to the vault; set while the vault is open (appearance/sync.ts). */
interface Writer {
  prefs: (prefs: AppearancePrefs) => void;
  library: (library: ThemeLibrary) => void;
}

let writer: Writer | null = null;

/** A change to the library not saved yet: edits (a slider drag) are saved once they settle. */
let pendingLibrary: { timer: ReturnType<typeof setTimeout>; library: ThemeLibrary } | null = null;
const SAVE_DELAY = 400;

function flushLibrary() {
  if (!pendingLibrary) return;
  clearTimeout(pendingLibrary.timer);
  const { library } = pendingLibrary;
  pendingLibrary = null;
  writer?.library(library);
}

export function setAppearanceWriter(w: Writer | null): void {
  // Closing the vault: what was changed is saved first.
  if (!w) flushLibrary();
  writer = w;
}

if (typeof window !== 'undefined') window.addEventListener('pagehide', flushLibrary);

interface AppearanceState {
  prefs: AppearancePrefs;
  library: ThemeLibrary;
  /** Changes preferences (and saves them in the vault). */
  setPrefs: (patch: Partial<AppearancePrefs>) => void;
  /** Adds or replaces a custom theme. */
  saveTheme: (theme: ThemeDef) => void;
  deleteTheme: (id: string) => void;
  /** Adds or replaces the listing of an imported asset. */
  addAsset: (meta: AssetMeta) => void;
  /**
   * Removes the listing of an imported asset. Themes whose background is that image lose it
   * (they show their background colour); themes naming a font fall back to their next font.
   */
  removeAsset: (id: string) => void;
  /** Takes the vault's documents (no write back). */
  hydrate: (prefs: AppearancePrefs | null, library: ThemeLibrary | null) => void;
}

export const useAppearance = create<AppearanceState>()(
  persist(
    (set, get) => {
      const setLibrary = (library: ThemeLibrary) => {
        set({ library });
        if (pendingLibrary) clearTimeout(pendingLibrary.timer);
        pendingLibrary = { timer: setTimeout(flushLibrary, SAVE_DELAY), library };
      };
      return {
        prefs: initialPrefs(),
        library: EMPTY_LIBRARY,
        setPrefs: (patch) => {
          const prefs = { ...get().prefs, ...patch };
          set({ prefs });
          writer?.prefs(prefs);
        },
        saveTheme: (theme) => {
          const { library } = get();
          const exists = library.themes.some((t) => t.id === theme.id);
          setLibrary({
            ...library,
            themes: exists
              ? library.themes.map((t) => (t.id === theme.id ? theme : t))
              : [...library.themes, theme],
          });
        },
        deleteTheme: (id) => {
          const { library, prefs } = get();
          setLibrary({ ...library, themes: library.themes.filter((t) => t.id !== id) });
          // A deleted active theme gives way to the default.
          if (prefs.themeDark === id) get().setPrefs({ themeDark: DEFAULT_DARK });
          if (prefs.themeLight === id) get().setPrefs({ themeLight: DEFAULT_LIGHT });
        },
        addAsset: (meta) => {
          const { library } = get();
          setLibrary({
            ...library,
            assets: [...library.assets.filter((a) => a.id !== meta.id), meta],
          });
        },
        removeAsset: (id) => {
          const { library } = get();
          setLibrary({
            ...library,
            assets: library.assets.filter((a) => a.id !== id),
            themes: library.themes.map((t) =>
              usesImage(t, id) ? { ...t, background: { ...t.background, asset: '' } } : t,
            ),
          });
        },
        // While a change waits to be saved, the vault's (older) library doesn't replace it.
        hydrate: (prefs, library) =>
          set((s) => ({
            prefs: prefs ?? s.prefs,
            library: library && !pendingLibrary ? library : s.library,
          })),
      };
    },
    {
      name: 'termwire:appearance',
      storage: uiStorage<Pick<AppearanceState, 'prefs' | 'library'>>(),
      version: 1,
      partialize: (s) => ({ prefs: s.prefs, library: s.library }),
      // What is stored on the device is checked like what comes from the vault.
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<AppearanceState>;
        return {
          ...current,
          prefs: p.prefs ? cleanPrefs(p.prefs) : current.prefs,
          library: p.library ? cleanLibrary(p.library) : current.library,
        };
      },
    },
  ),
);
