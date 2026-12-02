// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it, vi } from 'vitest';

import { beginLayoutDrag, isLayoutDragging, onLayoutDragEnd } from './layoutDrag';

describe('layout drags', () => {
  it('tells listeners once the last drag ends, once', () => {
    const ended = vi.fn();
    const off = onLayoutDragEnd(ended);
    expect(isLayoutDragging()).toBe(false);
    const endA = beginLayoutDrag();
    const endB = beginLayoutDrag();
    expect(isLayoutDragging()).toBe(true);
    endA();
    endA();
    expect(isLayoutDragging()).toBe(true);
    expect(ended).not.toHaveBeenCalled();
    endB();
    expect(isLayoutDragging()).toBe(false);
    expect(ended).toHaveBeenCalledTimes(1);
    off();
    beginLayoutDrag()();
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it('marks the root element while a drag lasts, with its direction', () => {
    const root = document.documentElement;
    expect(root.dataset.layoutDrag).toBeUndefined();
    const endA = beginLayoutDrag('y');
    expect(root.dataset.layoutDrag).toBe('y');
    const endB = beginLayoutDrag('x');
    endA();
    expect(root.dataset.layoutDrag).toBe('x');
    endB();
    expect(root.dataset.layoutDrag).toBeUndefined();
  });
});
