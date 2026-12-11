// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Keeps the appearance store and the vault in step while the vault is open: the vault's
 * documents (changed here, on another device or by sync) go into the store, and changes made
 * in the store are saved to the vault. On the first unlock after an update, preferences from
 * before themes (or from this device's cache) are saved to the vault.
 */
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { commands } from '@/lib/ipc';
import { useSettings } from '@/lib/queries';

import { cleanLibrary, cleanPrefs } from './prefs';
import { setAppearanceWriter, useAppearance } from './store';

export const PREFS_DOC = 'appearance';
export const LIBRARY_DOC = 'themes';

/** Mounted while the vault is open (app/Shell.tsx). */
export function useAppearanceSync(): void {
  const qc = useQueryClient();
  const prefsDoc = useSettings<Record<string, unknown>>(PREFS_DOC, {});
  const libraryDoc = useSettings<Record<string, unknown>>(LIBRARY_DOC, {});

  // First unlock after the update (or on a new vault): this device's choices go to the vault.
  useEffect(() => {
    const run = { cancelled: false };
    void (async () => {
      const [prefs, library] = await Promise.all([
        commands.getSettings(PREFS_DOC),
        commands.getSettings(LIBRARY_DOC),
      ]);
      if (run.cancelled) return;
      const local = useAppearance.getState();
      if (prefs === null) await commands.saveSettings(PREFS_DOC, local.prefs, false);
      if (library === null && local.library.themes.length + local.library.assets.length > 0) {
        await commands.saveSettings(LIBRARY_DOC, local.library, false);
      }
      await qc.invalidateQueries({ queryKey: ['settings', PREFS_DOC] });
      await qc.invalidateQueries({ queryKey: ['settings', LIBRARY_DOC] });
    })().catch(() => undefined);
    return () => {
      run.cancelled = true;
    };
  }, [qc]);

  useVaultToStore(prefsDoc, libraryDoc);

  // Store → vault.
  const { replace: replacePrefs } = prefsDoc;
  const { replace: replaceLibrary } = libraryDoc;
  useEffect(() => {
    setAppearanceWriter({
      prefs: (p) => replacePrefs(p as unknown as Record<string, unknown>),
      library: (l) => replaceLibrary(l as unknown as Record<string, unknown>),
    });
  });
  useEffect(() => () => setAppearanceWriter(null), []);
}

/**
 * Takes the vault's appearance documents into the store and never writes them: for the quick
 * terminal's window, which shows the theme the main window manages (`useAppearanceSync`).
 */
export function useAppearanceFollow(): void {
  useVaultToStore(
    useSettings<Record<string, unknown>>(PREFS_DOC, {}),
    useSettings<Record<string, unknown>>(LIBRARY_DOC, {}),
  );
}

interface Doc {
  settings: Record<string, unknown>;
  loading: boolean;
}

/** Vault → store, once loaded (an empty document is one not written yet: keep the store's). */
function useVaultToStore(prefsDoc: Doc, libraryDoc: Doc): void {
  const storedPrefs = prefsDoc.loading ? null : prefsDoc.settings;
  const storedLibrary = libraryDoc.loading ? null : libraryDoc.settings;
  useEffect(() => {
    useAppearance
      .getState()
      .hydrate(
        storedPrefs && Object.keys(storedPrefs).length > 0 ? cleanPrefs(storedPrefs) : null,
        storedLibrary && Object.keys(storedLibrary).length > 0 ? cleanLibrary(storedLibrary) : null,
      );
  }, [storedPrefs, storedLibrary]);
}
