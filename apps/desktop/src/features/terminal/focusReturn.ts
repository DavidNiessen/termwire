// SPDX-License-Identifier: GPL-3.0-or-later
/** Gives the keyboard back to the terminal when an app overlay (palette, new tab) closes. */
import { useEffect } from 'react';

import { useApp } from '@/stores/app';

import { terminalRegistry } from './registry';
import { activeTerminal } from './tabActions';

/**
 * Whether focus is somewhere the user still types or acts: a field, or anything inside a
 * dialog that is still open. Otherwise (the page, the button that opened the overlay) the
 * terminal takes it.
 */
export function focusIsElsewhere(el: Element | null): boolean {
  if (!el || el === document.body) return false;
  if (el.closest('.xterm')) return false;
  if (el.closest('[role="dialog"], [role="alertdialog"], [role="menu"]')) return true;
  return el.matches('input, textarea, select, [contenteditable="true"]');
}

/** After the palette or the new-tab picker closes, the active terminal gets the keyboard. */
export function useTerminalFocusReturn(): void {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = useApp.subscribe((s, prev) => {
      const closed = (prev.paletteOpen && !s.paletteOpen) || (prev.newTabOpen && !s.newTabOpen);
      if (!closed) return;
      clearTimeout(timer);
      // After the dialog has put focus back where it was opened from.
      timer = setTimeout(() => {
        if (focusIsElsewhere(document.activeElement)) return;
        const tab = activeTerminal();
        if (tab) terminalRegistry.get(tab.id)?.focus();
      }, 60);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, []);
}
