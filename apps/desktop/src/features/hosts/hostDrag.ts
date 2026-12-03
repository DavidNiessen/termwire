// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Dragging host cards onto groups to move them.
 *
 * This uses pointer events, not HTML5 drag and drop: with Tauri's native drag-drop handling
 * enabled (needed for files dropped into file explorer tabs), WebView2 on Windows never delivers
 * HTML5 `dragover`/`drop` events to the page. A mouse or pen press on a card becomes a drag once
 * the pointer has moved a few pixels; touch presses never do, so the list still scrolls.
 *
 * Drop targets are found by the `data-host-drop` attribute: a group id, or an empty value for
 * "All hosts" (no group).
 */
import type { PointerEvent as ReactPointerEvent } from 'react';
import { create } from 'zustand';

import type { Host } from '@/lib/ipc';

/** Pixels the pointer must travel before a press becomes a drag. */
export const DRAG_THRESHOLD = 5;

/** Where a drop lands: a group, or `null` for no group ("All hosts"). */
export interface HostDropTarget {
  group: string | null;
}

/** The hosts a drag starting on `id` carries: the multi-selection if it contains `id`. */
export function draggedIds(id: string, multi: ReadonlySet<string>): string[] {
  return multi.has(id) ? [...multi] : [id];
}

/** The ids among `ids` that dropping onto `group` would actually move (not already there). */
export function hostsToMove(
  hosts: readonly Host[],
  ids: readonly string[],
  group: string | null,
): string[] {
  const byId = new Map(hosts.map((h) => [h.id, h]));
  return ids.filter((id) => {
    const h = byId.get(id);
    return h !== undefined && (h.group ?? null) !== group;
  });
}

/** The drop target an element belongs to (innermost `data-host-drop`), if any. */
export function dropTargetFromElement(el: Element | null): HostDropTarget | null {
  const target = el?.closest<HTMLElement>('[data-host-drop]');
  if (!target) return null;
  const group = target.dataset.hostDrop ?? '';
  return { group: group === '' ? null : group };
}

/** Attribute value marking a drop target for `group`. */
export function dropAttr(group: string | null): string {
  return group ?? '';
}

interface HostDragState {
  drag: {
    ids: string[];
    x: number;
    y: number;
    target: HostDropTarget | null;
    /** The hosts the drop would move; empty when it would change nothing. */
    moving: string[];
  } | null;
}

export const useHostDrag = create<HostDragState>()(() => ({ drag: null }));

/** Swallows the click that follows a drag (it would otherwise select or open something). */
function swallowNextClick() {
  const swallow = (e: Event) => {
    e.stopPropagation();
    e.preventDefault();
  };
  window.addEventListener('click', swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener('click', swallow, true), 0);
}

/**
 * Starts tracking a press on a host card. Once it becomes a drag, `resolve` says which hosts a
 * drop onto a target would move, and `onDrop` is called with them when the pointer is released
 * over a target that would move at least one host. Escape cancels the drag.
 */
export function startHostDrag(
  e: ReactPointerEvent,
  ids: readonly string[],
  resolve: (group: string | null) => string[],
  onDrop: (ids: string[], group: string | null) => void,
): void {
  if (e.button !== 0 || e.pointerType === 'touch' || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const pointerId = e.pointerId;
  const start = { x: e.clientX, y: e.clientY };
  const carried = [...ids];

  // Set by Escape: the drag is over, but the release still ends the press.
  let cancelled = false;

  const update = (x: number, y: number) => {
    const target = dropTargetFromElement(document.elementFromPoint(x, y));
    const moving = target ? resolve(target.group) : [];
    useHostDrag.setState({ drag: { ids: carried, x, y, target, moving } });
  };
  const cleanup = () => {
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('pointerup', onUp, true);
    window.removeEventListener('pointercancel', onCancel, true);
    window.removeEventListener('keydown', onKey, true);
  };
  const onMove = (m: PointerEvent) => {
    if (m.pointerId !== pointerId || cancelled) return;
    if (!useHostDrag.getState().drag) {
      if (Math.hypot(m.clientX - start.x, m.clientY - start.y) < DRAG_THRESHOLD) return;
      window.getSelection()?.removeAllRanges();
    }
    update(m.clientX, m.clientY);
  };
  const onUp = (u: PointerEvent) => {
    if (u.pointerId !== pointerId) return;
    cleanup();
    if (cancelled) {
      swallowNextClick();
      return;
    }
    const d = useHostDrag.getState().drag;
    if (!d) return;
    useHostDrag.setState({ drag: null });
    swallowNextClick();
    if (d.target && d.moving.length > 0) onDrop(d.moving, d.target.group);
  };
  const onCancel = () => {
    cleanup();
    useHostDrag.setState({ drag: null });
  };
  const onKey = (k: KeyboardEvent) => {
    if (k.key !== 'Escape' || cancelled || !useHostDrag.getState().drag) return;
    k.preventDefault();
    k.stopPropagation();
    cancelled = true;
    useHostDrag.setState({ drag: null });
  };
  window.addEventListener('pointermove', onMove, true);
  window.addEventListener('pointerup', onUp, true);
  window.addEventListener('pointercancel', onCancel, true);
  window.addEventListener('keydown', onKey, true);
}
