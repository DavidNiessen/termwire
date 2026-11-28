// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Multi-selection for file lists, as in desktop file managers: click selects one, Mod+click
 * toggles, Shift+click selects a range from the anchor, arrows move the focus (Shift extends).
 * Items are identified by key (the entry path); `order` is the visible order.
 */

export interface Selection {
  selected: ReadonlySet<string>;
  /** Start of Shift ranges (the last plainly clicked or toggled item). */
  anchor: string | null;
  /** The item with keyboard focus. */
  focus: string | null;
}

export const EMPTY_SELECTION: Selection = { selected: new Set(), anchor: null, focus: null };

export interface ClickModifiers {
  /** Ctrl on Windows/Linux, ⌘ on macOS. */
  toggle?: boolean;
  /** Shift. */
  range?: boolean;
}

function rangeKeys(order: readonly string[], from: string | null, to: string): string[] {
  const end = order.indexOf(to);
  if (end < 0) return [];
  const startIdx = from === null ? -1 : order.indexOf(from);
  const start = startIdx < 0 ? end : startIdx;
  const [lo, hi] = start <= end ? [start, end] : [end, start];
  return order.slice(lo, hi + 1);
}

/** Applies a click on `key`. */
export function clickSelect(
  sel: Selection,
  order: readonly string[],
  key: string,
  mods: ClickModifiers = {},
): Selection {
  if (mods.range) {
    const keys = rangeKeys(order, sel.anchor, key);
    const selected = new Set(mods.toggle ? sel.selected : []);
    for (const k of keys) selected.add(k);
    return { selected, anchor: sel.anchor ?? key, focus: key };
  }
  if (mods.toggle) {
    const selected = new Set(sel.selected);
    if (selected.has(key)) selected.delete(key);
    else selected.add(key);
    return { selected, anchor: key, focus: key };
  }
  return { selected: new Set([key]), anchor: key, focus: key };
}

/** Toggles `key` (touch selection mode). */
export function toggleSelect(sel: Selection, key: string): Selection {
  return clickSelect(sel, [], key, { toggle: true });
}

/** Selects `key` unless it is already part of the selection (right-click, drag start). */
export function ensureSelected(sel: Selection, key: string): Selection {
  return sel.selected.has(key) ? { ...sel, focus: key } : clickSelect(sel, [], key);
}

export function selectAll(sel: Selection, order: readonly string[]): Selection {
  return { selected: new Set(order), anchor: sel.anchor ?? order[0] ?? null, focus: sel.focus };
}

export function clearSelection(sel: Selection): Selection {
  return { selected: new Set(), anchor: null, focus: sel.focus };
}

export type FocusMove = 'up' | 'down' | 'home' | 'end' | 'pageUp' | 'pageDown';

/** Moves the keyboard focus; `extend` (Shift) selects the range from the anchor. */
export function moveFocus(
  sel: Selection,
  order: readonly string[],
  move: FocusMove,
  extend = false,
  page = 10,
): Selection {
  if (order.length === 0) return sel;
  const cur = sel.focus === null ? -1 : order.indexOf(sel.focus);
  const last = order.length - 1;
  let next: number;
  switch (move) {
    case 'up':
      next = cur < 0 ? last : Math.max(0, cur - 1);
      break;
    case 'down':
      next = cur < 0 ? 0 : Math.min(last, cur + 1);
      break;
    case 'home':
      next = 0;
      break;
    case 'end':
      next = last;
      break;
    case 'pageUp':
      next = Math.max(0, (cur < 0 ? 0 : cur) - page);
      break;
    case 'pageDown':
      next = Math.min(last, (cur < 0 ? 0 : cur) + page);
      break;
  }
  const key = order[next] ?? null;
  if (key === null) return sel;
  if (extend) {
    const anchor = sel.anchor ?? sel.focus ?? key;
    return { selected: new Set(rangeKeys(order, anchor, key)), anchor, focus: key };
  }
  return { selected: new Set([key]), anchor: key, focus: key };
}

/** Drops keys that are no longer listed (after a refresh, filter or navigation). */
export function pruneSelection(sel: Selection, order: readonly string[]): Selection {
  const present = new Set(order);
  const selected = [...sel.selected].filter((k) => present.has(k));
  const keep = (k: string | null) => (k !== null && present.has(k) ? k : null);
  if (
    selected.length === sel.selected.size &&
    keep(sel.anchor) === sel.anchor &&
    keep(sel.focus) === sel.focus
  )
    return sel;
  return { selected: new Set(selected), anchor: keep(sel.anchor), focus: keep(sel.focus) };
}
