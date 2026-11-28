// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import {
  clearSelection,
  clickSelect,
  EMPTY_SELECTION,
  ensureSelected,
  moveFocus,
  pruneSelection,
  selectAll,
  toggleSelect,
  type Selection,
} from './selection';

const order = ['a', 'b', 'c', 'd', 'e'];
const keys = (s: Selection) => [...s.selected].sort();

describe('file list selection', () => {
  it('a plain click selects one item and sets the anchor', () => {
    let s = clickSelect(EMPTY_SELECTION, order, 'b');
    s = clickSelect(s, order, 'd');
    expect(keys(s)).toEqual(['d']);
    expect(s.anchor).toBe('d');
    expect(s.focus).toBe('d');
  });

  it('Mod+click toggles items in and out', () => {
    let s = clickSelect(EMPTY_SELECTION, order, 'a');
    s = clickSelect(s, order, 'c', { toggle: true });
    expect(keys(s)).toEqual(['a', 'c']);
    s = clickSelect(s, order, 'a', { toggle: true });
    expect(keys(s)).toEqual(['c']);
    expect(s.anchor).toBe('a');
  });

  it('Shift+click selects the range from the anchor in either direction', () => {
    let s = clickSelect(EMPTY_SELECTION, order, 'b');
    s = clickSelect(s, order, 'd', { range: true });
    expect(keys(s)).toEqual(['b', 'c', 'd']);
    // The anchor stays, so a second Shift+click re-ranges from it.
    s = clickSelect(s, order, 'a', { range: true });
    expect(keys(s)).toEqual(['a', 'b']);
    expect(s.anchor).toBe('b');
  });

  it('Mod+Shift+click adds a range to the selection', () => {
    let s = clickSelect(EMPTY_SELECTION, order, 'a');
    s = clickSelect(s, order, 'd', { toggle: true });
    s = clickSelect(s, order, 'e', { toggle: true, range: true });
    expect(keys(s)).toEqual(['a', 'd', 'e']);
  });

  it('Shift+click without an anchor selects just that item', () => {
    const s = clickSelect(EMPTY_SELECTION, order, 'c', { range: true });
    expect(keys(s)).toEqual(['c']);
  });

  it('selects all and clears', () => {
    const s = selectAll(clickSelect(EMPTY_SELECTION, order, 'c'), order);
    expect(keys(s)).toEqual(order);
    expect(s.focus).toBe('c');
    const c = clearSelection(s);
    expect(c.selected.size).toBe(0);
    expect(c.anchor).toBeNull();
    expect(c.focus).toBe('c');
  });

  it('moves the focus with the arrow keys and extends with Shift', () => {
    let s = moveFocus(EMPTY_SELECTION, order, 'down');
    expect(keys(s)).toEqual(['a']);
    s = moveFocus(s, order, 'down');
    s = moveFocus(s, order, 'down', true);
    s = moveFocus(s, order, 'down', true);
    expect(keys(s)).toEqual(['b', 'c', 'd']);
    expect(s.focus).toBe('d');
    s = moveFocus(s, order, 'up', true);
    expect(keys(s)).toEqual(['b', 'c']);
    s = moveFocus(s, order, 'end');
    expect(keys(s)).toEqual(['e']);
    s = moveFocus(s, order, 'down');
    expect(s.focus).toBe('e');
    s = moveFocus(s, order, 'home', true);
    expect(keys(s)).toEqual(order);
    expect(moveFocus(EMPTY_SELECTION, order, 'up').focus).toBe('e');
    expect(moveFocus(s, order, 'pageDown', false, 2).focus).toBe('c');
    expect(moveFocus(EMPTY_SELECTION, [], 'down')).toBe(EMPTY_SELECTION);
  });

  it('keeps an existing selection when dragging or right-clicking a selected item', () => {
    const s = selectAll(EMPTY_SELECTION, order);
    expect(keys(ensureSelected(s, 'b'))).toEqual(order);
    expect(keys(ensureSelected(clickSelect(s, order, 'a'), 'c'))).toEqual(['c']);
  });

  it('toggles in touch selection mode', () => {
    let s = toggleSelect(EMPTY_SELECTION, 'a');
    s = toggleSelect(s, 'b');
    s = toggleSelect(s, 'a');
    expect(keys(s)).toEqual(['b']);
  });

  it('drops keys that are no longer listed and keeps the object when nothing changed', () => {
    const s = clickSelect(selectAll(EMPTY_SELECTION, order), order, 'e', { toggle: true });
    const p = pruneSelection(s, ['a', 'b']);
    expect(keys(p)).toEqual(['a', 'b']);
    expect(p.focus).toBeNull();
    expect(p.anchor).toBeNull();
    const same = clickSelect(EMPTY_SELECTION, order, 'a');
    expect(pruneSelection(same, order)).toBe(same);
  });
});
