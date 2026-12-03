// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Arrow keys that move the keyboard between the items of a list, a row of tabs or a grid of
 * cards (the tab bar, the Vault's sections, host cards, the settings sections…).
 */
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

import { arrowDirection, listStep, nearestInDirection, type Orientation } from './keyNav';

/** Whether `el` is on screen (not in a hidden tab, collapsed or `display: none`). */
export function isShown(el: Element): boolean {
  if (el.getClientRects().length === 0) return false;
  if (el.closest('[aria-hidden="true"], [inert]')) return false;
  return getComputedStyle(el).visibility !== 'hidden';
}

/** The items matching `selector` in `container` that are on screen, in document order. */
export function shownItems(container: Element, selector: string): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(selector)].filter(
    (el) => isShown(el) && !el.matches(':disabled, [aria-disabled="true"]'),
  );
}

/** Gives the keyboard to `el` and brings it into view. */
export function focusItem(el: HTMLElement): void {
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/**
 * Handles an arrow, Home or End key in `container`: the keyboard moves to the next item
 * matching `selector` (`grid`: ←/→ in reading order, ↑/↓ to the card above or below). Keys
 * with modifiers, keys from a text field and keys no item takes are left alone. Returns the
 * item moved to, if any.
 */
export function arrowFocus(
  e: KeyboardEvent | ReactKeyboardEvent,
  container: Element,
  selector: string,
  orientation: Orientation | 'grid',
): HTMLElement | null {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null;
  const target = e.target instanceof HTMLElement ? e.target : null;
  if (target?.closest('input, textarea, select, [contenteditable="true"], [role="menu"]')) {
    return null;
  }
  const items = shownItems(container, selector);
  const index = items.findIndex((el) => el === target || el.contains(target));
  let next: number | null;
  const dir = arrowDirection(e.key);
  if (orientation === 'grid' && (dir === 'up' || dir === 'down')) {
    next =
      index < 0
        ? 0
        : nearestInDirection(
            items.map((el) => el.getBoundingClientRect()),
            index,
            dir,
          );
  } else {
    next = listStep(
      e.key,
      index,
      items.length,
      orientation === 'grid' ? 'horizontal' : orientation,
      orientation !== 'grid',
    );
  }
  const el = next === null ? undefined : items[next];
  if (!el) return null;
  e.preventDefault();
  e.stopPropagation();
  if (el !== target) focusItem(el);
  return el;
}
