// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Tells TanStack Query whether the window has focus. On its own it only follows whether the
 * page is visible, so a window behind another one kept reading folders and git status on
 * servers every few seconds. Queries read again "every few seconds while the window has focus"
 * pause while it has not, and those read on focus are read when it gets it back.
 */
import { focusManager } from '@tanstack/react-query';
import { getCurrentWindow } from '@tauri-apps/api/window';

import { isMockIpc, isTauri } from './ipc';

let tracking = false;

/** Follows the window's focus from now on (once for the app). */
export function trackWindowFocus(): void {
  if (tracking) return;
  tracking = true;
  focusManager.setEventListener((setFocused) => {
    // The native window's focus: the webview's own focus events are not reliable on every
    // platform when another application comes to the front.
    if (isTauri() && !isMockIpc()) {
      let off: (() => void) | null = null;
      let gone = false;
      void getCurrentWindow()
        .onFocusChanged(({ payload }) => setFocused(payload))
        .then((unlisten) => {
          if (gone) unlisten();
          else off = unlisten;
        })
        .catch(() => undefined);
      return () => {
        gone = true;
        off?.();
      };
    }
    // In a browser (the mock core): the page's focus. A frame of the page that has the keyboard
    // (`hasFocus` counts it) is still the window having focus.
    let timer = 0;
    const update = () => {
      window.clearTimeout(timer);
      // After the blur: focus moving into a frame has landed there by then.
      timer = window.setTimeout(() =>
        setFocused(document.visibilityState === 'visible' && document.hasFocus()),
      );
    };
    window.addEventListener('focus', update);
    window.addEventListener('blur', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', update);
      window.removeEventListener('blur', update);
      document.removeEventListener('visibilitychange', update);
    };
  });
}
