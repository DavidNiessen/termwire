// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * In production builds the webview's own shortcuts (reload, print, save page, view source, find
 * in page, history, downloads, developer tools, back/forward, page zoom) do nothing: they would
 * reload or navigate away from the app, or show browser UI that does not belong in it.
 *
 * Only the default action is cancelled, after everything else saw the key (a window listener
 * in the bubbling phase, never stopping the event): Ctrl+R still reaches the shell in a
 * terminal, Ctrl+F still works where the app has a search, and app shortcuts are unaffected.
 */
import { useEffect } from 'react';

import { isApple, usePlatform } from '@/lib/platform';

/**
 * Whether `e` would trigger one of the webview's own commands on an Apple (`apple`) or other
 * platform. On Apple platforms those use ⌘ alone: Control and Option keys are text editing
 * there (⌃F, ⌃P, ⌃D, ⌃H, ⌃O move or delete; ⌥← and ⌥→ move by word), never browser commands.
 */
export function isBrowserShortcut(
  e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  apple: boolean,
): boolean {
  const mod = apple ? e.metaKey : e.ctrlKey || e.metaKey;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (['F3', 'F5', 'F7', 'F12', 'BrowserBack', 'BrowserForward', 'BrowserRefresh'].includes(key))
    return true;
  if (!apple && e.altKey && !mod && (key === 'ArrowLeft' || key === 'ArrowRight' || key === 'Home'))
    return true;
  if (!mod) return false;
  // Ctrl/⌘ + reload, print, save, source, find (next), history, downloads, bookmarks, open.
  if (!e.shiftKey && ['r', 'p', 's', 'u', 'f', 'g', 'h', 'j', 'd', 'o', 'l'].includes(key))
    return true;
  // Hard reload, developer tools, print preview.
  if (e.shiftKey && ['r', 'i', 'j', 'c', 'p', 'delete'].includes(key.toLowerCase())) return true;
  // Page zoom.
  return ['+', '=', '-', '_', '0'].includes(key);
}

/** Cancels the webview's own shortcuts in production builds (see the module docs). */
export function useBlockBrowserShortcuts(): void {
  const apple = isApple(usePlatform());
  useEffect(() => {
    if (import.meta.env.DEV) return;
    const onKey = (e: KeyboardEvent) => {
      if (isBrowserShortcut(e, apple)) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [apple]);
}
