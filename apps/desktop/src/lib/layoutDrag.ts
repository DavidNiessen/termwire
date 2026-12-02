// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Whether a divider or a panel's edge is being dragged. Work that a size change sets off and
 * that is too slow for every frame (fitting a terminal: reflowing its buffer, redrawing its
 * canvas, resizing its PTY; laying out an editor) waits for the drag to end.
 *
 * During a drag the root element carries `data-layout-drag` (`x` or `y`, the direction):
 * the styles keep the resize cursor everywhere, select no text and pause the animated
 * background (see styles/index.css).
 */
let drags = 0;
const listeners = new Set<() => void>();

export function isLayoutDragging(): boolean {
  return drags > 0;
}

/**
 * Starts a layout drag along `axis` (`x`: a vertical divider moved sideways); the returned
 * function ends it (calling it again does nothing).
 */
export function beginLayoutDrag(axis: 'x' | 'y' = 'x'): () => void {
  drags++;
  document.documentElement.dataset.layoutDrag = axis;
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    drags--;
    if (drags > 0) return;
    delete document.documentElement.dataset.layoutDrag;
    for (const l of [...listeners]) l();
  };
}

/** Calls `listener` whenever the last layout drag ends; returns the unsubscribe function. */
export function onLayoutDragEnd(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
