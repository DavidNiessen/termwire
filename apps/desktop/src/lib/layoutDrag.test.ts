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
});
