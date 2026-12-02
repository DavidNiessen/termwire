// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Whether a divider or a panel's edge is being dragged. Work that a size change sets off and
 * that is too slow for every frame (fitting a terminal: reflowing its buffer, redrawing its
 * canvas, resizing its PTY) waits for the drag to end.
 */
let drags = 0;
const listeners = new Set<() => void>();

export function isLayoutDragging(): boolean {
  return drags > 0;
}

/** Starts a layout drag; the returned function ends it (calling it again does nothing). */
export function beginLayoutDrag(): () => void {
  drags++;
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    drags--;
    if (drags === 0) for (const l of [...listeners]) l();
  };
}

/** Calls `listener` whenever the last layout drag ends; returns the unsubscribe function. */
export function onLayoutDragEnd(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
