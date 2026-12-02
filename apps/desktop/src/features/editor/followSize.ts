// SPDX-License-Identifier: GPL-3.0-or-later
import { isLayoutDragging, onLayoutDragEnd } from '@/lib/layoutDrag';

/** A Monaco editor or diff editor. */
interface Layoutable {
  layout(dimension?: { width: number; height: number }): void;
}

/**
 * Lays `editor` out at the size of `el` whenever it changes (what Monaco's `automaticLayout`
 * does), but not every frame while a divider or the explorer's edge is dragged: a layout
 * renders every line again. Then the editor keeps its size, clipped by `el` or showing its
 * background at a growing edge, and is laid out once the drag ends (as terminals fit then).
 * Returns the function that stops following.
 */
export function followSize(editor: Layoutable, el: HTMLElement): () => void {
  let size: { width: number; height: number } | null = null;
  let pending = false;
  const layout = () => {
    pending = false;
    if (size) editor.layout(size);
  };
  const ro = new ResizeObserver((entries) => {
    const box = entries.at(-1)?.contentRect;
    if (!box) return;
    size = { width: box.width, height: box.height };
    if (isLayoutDragging()) pending = true;
    else layout();
  });
  const offDragEnd = onLayoutDragEnd(() => {
    if (pending) layout();
  });
  ro.observe(el);
  return () => {
    ro.disconnect();
    offDragEnd();
  };
}
