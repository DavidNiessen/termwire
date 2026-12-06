// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Keeps the keyboard where the user works. It goes back to the pane it came from (a terminal,
 * an editor, a file explorer) when an app overlay (palette, new tab) closes, and whenever it
 * would otherwise be lost: a panel that had it closes (project explorer, side panel), a dialog
 * or menu closes over a pane that is gone, another tab shows. Opening a panel leaves it where
 * it is; F6 or a panel's "focus" key moves it there.
 *
 * Also the keys every part of the window shares: Esc in the tab bar or the side panel returns
 * to the pane, Shift+F10 and the context-menu key open the focused item's context menu.
 */
import { useEffect } from 'react';

import { VAULT_TAB, useApp, type Tab } from '@/stores/app';

import { useExplorer } from '../explorer/store';
import { terminalAt } from '../terminal/registry';
import { isShown } from './arrowFocus';
import { focusMain, inOverlay, regionMoves, regionOf, trackRegionFocus } from './regions';

/**
 * Whether focus is somewhere the user still types or acts: a field, a code editor, or anything
 * inside a dialog that is still open. Otherwise (the page, the button that opened the overlay)
 * the focused pane takes it.
 */
export function focusIsElsewhere(el: Element | null): boolean {
  if (!el || el === document.body) return false;
  if (el.closest('.xterm')) return false;
  if (el.closest('[role="dialog"], [role="alertdialog"], [role="menu"]')) return true;
  // Monaco's text input is no field (an EditContext element).
  if (el.closest('.monaco-editor')) return true;
  return el.matches('input, textarea, select, [contenteditable="true"]');
}

/**
 * Whether nothing useful has the keyboard: the page itself, or an element that is gone or
 * hidden (in a closed panel or another tab), where keys would go nowhere.
 */
export function focusIsLost(el: Element | null): boolean {
  if (!el || el === document.body || el === document.documentElement) return true;
  if (!el.isConnected) return true;
  // A terminal of another tab: its layer box is hidden. (Terminals and code editors take keys
  // in a hidden input of their own: whether they are on screen is what counts.)
  return !isShown(el.closest('.xterm, .monaco-editor') ?? el);
}

/**
 * Whether the active tab changed only because a tab was split into panes or a split went back
 * to a tab: the split moves the keyboard itself (WorkspaceView).
 */
function splitChange(
  s: { tabs: Tab[]; activeTab: string },
  prev: { tabs: Tab[]; activeTab: string },
): boolean {
  const now = s.tabs.find((t) => t.id === s.activeTab);
  // (The split may be gone already: its last pane but one closed.)
  const before = prev.tabs.find((t) => t.id === prev.activeTab);
  return (
    (now?.kind === 'workspace' && now.panes.includes(prev.activeTab)) ||
    (before?.kind === 'workspace' && before.panes.includes(s.activeTab))
  );
}

/** The session tab shown last before the Home tab (where closing Settings goes back to). */
let lastTab: string | null = null;

useApp.subscribe((s, prev) => {
  if (s.activeTab !== prev.activeTab && prev.activeTab !== VAULT_TAB) lastTab = prev.activeTab;
});

/** The session tab shown last, if it is still open. */
export function lastSessionTab(): string | null {
  const { tabs } = useApp.getState();
  return lastTab && tabs.some((t) => t.id === lastTab) ? lastTab : null;
}

/**
 * Shows Settings, or closes it when it shows: back to the tab you came from, with the keyboard
 * where it was there.
 */
export function toggleSettings(): void {
  const s = useApp.getState();
  const back = lastSessionTab();
  if (s.activeTab === VAULT_TAB && s.section === 'settings' && back) s.activate(back);
  else s.setSection('settings');
}

/** An overlay that keeps the keyboard while it is open. */
const OVERLAY = '[role="dialog"], [role="alertdialog"], [role="menu"]';

function overlayOpen(): boolean {
  return [...document.querySelectorAll(OVERLAY)].some((el) => isShown(el));
}

/**
 * Whether `el` is in a region of its own the user moved to (the project explorer, the side
 * panel, the Home tab's lists), not the tab bar or a terminal.
 */
function inOtherRegion(el: Element | null): boolean {
  if (focusIsLost(el) || el?.closest('.xterm')) return false;
  const region = regionOf(el)?.dataset.region;
  return region !== undefined && region !== 'tabs';
}

/** The user has text selected outside a field (taking the keyboard away would drop it). */
function selecting(): boolean {
  const sel = window.getSelection();
  return Boolean(sel && !sel.isCollapsed && sel.toString().trim());
}

/** Gives the keyboard back to the active tab's content if it was lost. */
function restoreIfLost(): void {
  if (overlayOpen() || selecting()) return;
  if (focusIsLost(document.activeElement)) focusMain();
}

/** Keys with no modifier that type or edit (where the keyboard was lost, they go to the pane). */
function typingKey(e: KeyboardEvent): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return false;
  return (
    e.key.length === 1 ||
    ['Enter', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(
      e.key,
    )
  );
}

/** Opens the context menu of the focused element, as a right-click on it would. */
function openContextMenu(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  const x = Math.round(r.left + Math.min(r.width / 2, 24));
  const y = Math.round(r.top + Math.min(r.height, 32) / 2);
  const ev = new MouseEvent('contextmenu', {
    bubbles: true,
    cancelable: true,
    composed: true,
    button: 2,
    clientX: x,
    clientY: y,
    screenX: x,
    screenY: y,
  });
  el.dispatchEvent(ev);
  return ev.defaultPrevented;
}

/** Installs the focus rules of the module comment (once, in the app shell). */
export function useFocusReturn(): void {
  useEffect(() => {
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (fn: () => void, ms: number) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        fn();
      }, ms);
      timers.add(timer);
    };

    // After the palette or the new-tab picker closes, the focused pane gets the keyboard (also
    // from the button that opened it).
    const offApp = useApp.subscribe((s, prev) => {
      const closed = (prev.paletteOpen && !s.paletteOpen) || (prev.newTabOpen && !s.newTabOpen);
      if (closed) {
        // After the dialog has put focus back where it was opened from.
        later(() => {
          const el = document.activeElement;
          if (!focusIsElsewhere(el) && !inOtherRegion(el)) focusMain();
        }, 60);
        return;
      }
      if (s.activeTab !== prev.activeTab && !splitChange(s, prev)) {
        // Another tab shows: its content takes the keyboard from the tab bar (a click or Enter
        // on a tab) or from the tab that went away (whose hidden terminal would otherwise get
        // the keys). A new tab's terminal or editor may take a moment to be there. Not once the
        // user took the keyboard elsewhere (F6 right after Ctrl+1).
        const tab = s.activeTab;
        const moved = regionMoves();
        const settle = (tries: number) => {
          if (useApp.getState().activeTab !== tab || overlayOpen()) return;
          if (regionMoves() !== moved) return;
          const el = document.activeElement;
          if (!focusIsLost(el) && regionOf(el)?.dataset.region !== 'tabs') return;
          // A field took the keyboard meanwhile (a double-click renames the tab): keep it there.
          if (focusIsElsewhere(el)) return;
          focusMain();
          if (focusIsLost(document.activeElement) && tries > 0) later(() => settle(tries - 1), 50);
        };
        requestAnimationFrame(() => settle(10));
        return;
      }
      if (s.sidePanelOpen !== prev.sidePanelOpen || s.section !== prev.section) {
        later(restoreIfLost, 30);
      }
    });
    // The project explorer closed with the keyboard in it.
    const offExplorer = useExplorer.subscribe((s, prev) => {
      if (s.open !== prev.open) later(restoreIfLost, 30);
    });

    // A dialog, menu or popover closed: when it cannot give the keyboard back to where it was
    // opened from (that is gone), the pane takes it.
    const observer = new MutationObserver((records) => {
      const closed = records.some((r) =>
        [...r.removedNodes].some(
          (n) => n instanceof Element && (n.matches(OVERLAY) || n.querySelector(OVERLAY)),
        ),
      );
      if (closed) later(restoreIfLost, 80);
    });
    observer.observe(document.body, { childList: true });

    // Typing with the keyboard lost (a click on the window's background, a panel that closed,
    // a terminal of a tab no longer shown): the keys go to the pane, as if it had kept the
    // keyboard. Before anything else sees the key (the hidden terminal would take it).
    const onLostKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      if (e.defaultPrevented || !focusIsLost(el) || !typingKey(e) || overlayOpen()) return;
      focusMain();
      const now = document.activeElement;
      if (!now || now === el || focusIsLost(now)) return;
      e.stopPropagation();
      const term = now.closest('.xterm') ? terminalAt(now) : undefined;
      if (term && e.key.length === 1) {
        // As if typed there.
        e.preventDefault();
        term.term.input(e.key);
        return;
      }
      // Characters reach the new focus by themselves (keypress and input follow keydown);
      // keys without one are handed over.
      if (e.key.length !== 1) {
        const copy = new KeyboardEvent('keydown', {
          key: e.key,
          code: e.code,
          shiftKey: e.shiftKey,
          bubbles: true,
          cancelable: true,
        });
        now.dispatchEvent(copy);
        if (copy.defaultPrevented || term) e.preventDefault();
      }
    };
    window.addEventListener('keydown', onLostKey, { capture: true });

    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const el = document.activeElement;
      if (!(el instanceof HTMLElement) || inOverlay(el)) return;
      const field = el.closest('input, textarea, select, [contenteditable="true"]');
      // Esc in the tab bar or the side panel: back to the pane.
      if (e.key === 'Escape' && !field && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const region = regionOf(el)?.dataset.region;
        if (region === 'tabs' || region === 'sidePanel') {
          e.preventDefault();
          focusMain(true);
        }
        return;
      }
      // Shift+F10 and the context-menu key: the focused item's context menu (the code editor
      // and the terminal handle these keys themselves).
      const menuKey =
        e.key === 'ContextMenu' ||
        (e.key === 'F10' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey);
      if (menuKey && !field && !el.closest('.monaco-editor, .xterm') && el !== document.body) {
        if (openContextMenu(el)) e.preventDefault();
      }
    };
    window.addEventListener('keydown', onKey);
    const offTrack = trackRegionFocus();

    return () => {
      for (const timer of timers) clearTimeout(timer);
      offApp();
      offExplorer();
      observer.disconnect();
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keydown', onLostKey, { capture: true });
      offTrack();
    };
  }, []);
}
