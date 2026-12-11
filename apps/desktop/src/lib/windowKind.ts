// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Which window this page is: the main window, or the quick terminal (a window of its own that
 * the core opens with `index.html?window=quick`, see `src-tauri/src/quick`).
 */
import { createJSONStorage, type StateStorage } from 'zustand/middleware';

/** Whether a page address is the quick terminal's. */
export function isQuickUrl(search: string): boolean {
  return new URLSearchParams(search).get('window') === 'quick';
}

const quick = typeof window !== 'undefined' && isQuickUrl(window.location.search);

/** Whether this page is the quick terminal's window. */
export function isQuickWindow(): boolean {
  return quick;
}

/** Reads `storage` and never writes it. */
export function readOnly(storage: StateStorage): StateStorage {
  return {
    getItem: (name) => storage.getItem(name),
    setItem: () => undefined,
    removeItem: () => undefined,
  };
}

/**
 * Storage for the UI's persisted stores. Both windows share the device's storage: the quick
 * terminal reads what the main window saved (theme, view choices) but never writes it, so its
 * own copy, loaded when it opened, cannot overwrite newer choices made in the main window.
 */
export function uiStorage<S>() {
  return createJSONStorage<S>(() => (isQuickWindow() ? readOnly(localStorage) : localStorage));
}
