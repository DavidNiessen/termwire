// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The window's regions, which F6 and Shift+F6 move the keyboard between (as in VS Code and
 * browsers): the title bar with the tabs, the project explorer, the panes of the tab, the
 * focused editor's status line, the terminal side panel; on the Home tab its navigation, the
 * section and the inspector.
 *
 * A region is an element with `data-region`. The keyboard goes back to where it was in a
 * region (remembered per region element), else to the first element `data-region-target`
 * names (selectors in order of preference, e.g. the active tab), else to the region itself if it can take focus, else to its first
 * control. The panes region of a session tab (`data-region-tab`) gives the keyboard to the
 * tab's focused pane: its terminal, editor or file list.
 */
import { VAULT_TAB, useApp } from '@/stores/app';

import { useExplorer } from '../explorer/store';
import { focusPaneElement, focusedPane } from '../workspaces/paneFocus';
import { isShown } from './arrowFocus';
import { stepRegion } from './keyNav';

export type RegionId = 'tabs' | 'nav' | 'explorer' | 'main' | 'status' | 'sidePanel' | 'inspector';

const TABBABLE =
  'button:not([disabled]), a[href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Where the keyboard was last in each region. */
const lastFocus = new WeakMap<HTMLElement, HTMLElement>();

/** How often the user moved the keyboard to a region (F6, a key that focuses a panel). */
let moves = 0;

/**
 * A count that changes whenever the user moves the keyboard to a region: what moves it on its
 * own a moment later (another tab showing) leaves it where the user took it meanwhile.
 */
export function regionMoves(): number {
  return moves;
}

/** The regions on screen, in reading order. */
export function regionsOnScreen(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[data-region]')].filter(isShown);
}

/** The panes region on screen (the active tab's). */
function mainRegion(): HTMLElement | null {
  return regionsOnScreen().find((r) => r.dataset.region === 'main') ?? null;
}

/**
 * The region `el` is in. Terminals are drawn in a layer of their own above the panes, so the
 * keyboard in a terminal is in the panes region.
 */
export function regionOf(el: Element | null): HTMLElement | null {
  if (!el || el === document.body) return null;
  const region = el.closest<HTMLElement>('[data-region]');
  if (region) return region;
  return el.closest('[data-terminal-layer]') ? mainRegion() : null;
}

/** Remembers where the keyboard is in its region (installed once by the app shell). */
export function trackRegionFocus(): () => void {
  const onFocus = (e: FocusEvent) => {
    const el = e.target instanceof HTMLElement ? e.target : null;
    const region = el?.closest<HTMLElement>('[data-region]');
    if (el && region && el !== region) lastFocus.set(region, el);
  };
  document.addEventListener('focusin', onFocus);
  return () => document.removeEventListener('focusin', onFocus);
}

/** The element of the pane that has the keyboard in tab `tabId` (a split's focused pane). */
function paneElement(tabId: string): HTMLElement | null {
  const { tabs } = useApp.getState();
  const pane = focusedPane(tabs, tabId);
  if (!pane) return null;
  return (
    [...document.querySelectorAll<HTMLElement>(`[data-drop-pane="${CSS.escape(pane.id)}"]`)].find(
      isShown,
    ) ?? null
  );
}

/** Shows briefly where the keyboard went (an accent outline over `el`). */
export function flashFocus(el: Element | null): void {
  if (!el) return;
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return;
  for (const old of document.querySelectorAll('[data-focus-flash]')) old.remove();
  const mark = document.createElement('div');
  mark.dataset.focusFlash = (el as HTMLElement).dataset.region ?? 'pane';
  mark.setAttribute('aria-hidden', 'true');
  mark.className = 'focus-flash';
  Object.assign(mark.style, {
    left: `${String(r.left)}px`,
    top: `${String(r.top)}px`,
    width: `${String(r.width)}px`,
    height: `${String(r.height)}px`,
  });
  document.body.append(mark);
  setTimeout(() => mark.remove(), 900);
}

/** Shows briefly which pane of tab `tabId` has the keyboard now. */
export function flashPane(tabId: string): void {
  requestAnimationFrame(() => flashFocus(paneElement(tabId)));
}

function focusIn(el: HTMLElement | null | undefined): boolean {
  if (!el?.isConnected || !isShown(el)) return false;
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  return document.activeElement === el || el.contains(document.activeElement);
}

/** Gives the keyboard to region `region` (see the module comment). */
export function focusRegion(region: HTMLElement, flash = true): boolean {
  const tabId = region.dataset.regionTab;
  if (tabId) {
    const pane = focusedPane(useApp.getState().tabs, tabId);
    if (!pane) return false;
    // From a region inside the pane (an editor's status line): to the pane's own text.
    const el = document.activeElement;
    if (el instanceof HTMLElement && region.contains(el) && regionOf(el) !== region) el.blur();
    focusPaneElement(pane.id);
    if (flash) flashFocus(paneElement(tabId) ?? region);
    return true;
  }
  const remembered = lastFocus.get(region);
  const ok =
    (remembered !== undefined && region.contains(remembered) && focusIn(remembered)) ||
    // The selectors in their order of preference (not the elements in document order).
    (region.dataset.regionTarget ?? '')
      .split(',')
      .filter((sel) => sel.trim())
      .some((sel) => [...region.querySelectorAll<HTMLElement>(sel)].some(focusIn)) ||
    (region.hasAttribute('tabindex') && focusIn(region)) ||
    [...region.querySelectorAll<HTMLElement>(TABBABLE)].some(focusIn);
  if (ok && flash) flashFocus(region);
  return ok;
}

/** Whether the keyboard is in a dialog, menu or other overlay (which keeps it). */
export function inOverlay(el: Element | null): boolean {
  return Boolean(
    el?.closest(
      '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"][data-radix-select-viewport], [data-radix-popper-content-wrapper]',
    ),
  );
}

/** Moves the keyboard to the next (`delta` 1) or previous (-1) region. */
export function cycleRegion(delta: 1 | -1): boolean {
  moves++;
  const regions = regionsOnScreen();
  // An editor's status line is a region inside the panes region: the innermost one counts.
  let current = regionOf(document.activeElement);
  if (current && !regions.includes(current)) current = null;
  const start = current;
  let next = stepRegion(regions, current, delta);
  // Skip a region that takes no focus (an empty explorer, say).
  for (let i = 0; next && i < regions.length; i++) {
    if (next !== start && focusRegion(next)) return true;
    next = stepRegion(regions, next, delta);
  }
  return false;
}

/** Focuses region `id` on screen, if there is one. */
export function focusRegionById(id: RegionId): boolean {
  moves++;
  const region = regionsOnScreen().find((r) => r.dataset.region === id);
  return region ? focusRegion(region) : false;
}

/**
 * Gives the keyboard to the active tab's content: the focused pane of a session tab, the
 * section of the Home tab.
 */
export function focusMain(flash = false): boolean {
  const { tabs, activeTab } = useApp.getState();
  if (activeTab !== VAULT_TAB) {
    const pane = focusedPane(tabs, activeTab);
    if (pane) {
      focusPaneElement(pane.id);
      if (flash) flashPane(activeTab);
      return true;
    }
  }
  const main = mainRegion();
  return main ? focusRegion(main, flash) : false;
}

/**
 * Gives the keyboard to the project explorer beside a terminal or editor tab, opening it if it
 * is closed. Returns `false` where the tab has none.
 */
export function focusProjectExplorer(): boolean {
  const { tabs, activeTab } = useApp.getState();
  const kind = tabs.find((x) => x.id === activeTab)?.kind;
  if (kind !== 'terminal' && kind !== 'workspace' && kind !== 'editor') return false;
  const explorer = useExplorer.getState();
  // Open: back to where the keyboard was in it. Closed: it opens with the tree focused.
  if (!explorer.open || !focusRegionById('explorer')) explorer.setOpen(true, true);
  return true;
}
