// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Dragging the chips of the prompt editor (Settings → Terminal → Prompt): the chips of the
 * prompt are moved within it or dragged out to remove them, the chips not in it are dragged in
 * at a chosen place.
 *
 * Built on pointer events, not HTML drag and drop: in the desktop app the webview's drag and
 * drop is the window's file drop. A mouse or pen picks a chip up once it moves a few pixels; a
 * finger has to hold it first, so that a swipe over the chips still scrolls the page.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
} from 'react';

import type { ChipId } from './promptContext';

/** Where a dragged chip comes from: the prompt, or the chips that can be added. */
export type DragFrom = 'chosen' | 'palette';
/** What a dragged chip is over: the prompt, the chips that can be added, or neither. */
export type DropZone = 'row' | 'palette' | null;

/** How far (px) a mouse or pen moves before a press becomes a drag. */
export const MOVE_THRESHOLD = 3;
/** How long (ms) a finger holds a chip before it is picked up. */
export const HOLD_MS = 300;
/** How far (px) a finger may move while holding; further, and the page scrolls instead. */
export const HOLD_SLOP = 8;

/** `list` with the item at `from` moved to `to`. */
export function moveChip(list: ChipId[], from: number, to: number): ChipId[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  if (item === undefined) return list;
  next.splice(Math.max(0, Math.min(next.length, to)), 0, item);
  return next;
}

/** `list` with `id` (taken out first if it is in it) put at `index` of the others. */
export function placeChip(list: ChipId[], id: ChipId, index: number): ChipId[] {
  const others = list.filter((c) => c !== id);
  const at = Math.max(0, Math.min(others.length, index));
  return [...others.slice(0, at), id, ...others.slice(at)];
}

/**
 * How many of the chips (their boxes, in reading order; rows wrap) come before the point
 * `x`, `y`: the rows above it, and on its row the chips whose middle it is right of.
 */
export function insertionIndex(
  rects: readonly Pick<DOMRect, 'top' | 'bottom' | 'left' | 'width'>[],
  x: number,
  y: number,
): number {
  return rects.filter((r) => r.bottom < y || (r.top <= y && x > r.left + r.width / 2)).length;
}

/** A drag under way (or a press that may become one). */
export interface ChipDrag {
  id: ChipId;
  from: DragFrom;
  pointerType: string;
  /** Picked up (moved far enough, or held), not only pressed. */
  active: boolean;
  /** The pointer. */
  x: number;
  y: number;
  /** Where in the chip it was grabbed, and the chip's size (for the chip that follows it). */
  grabX: number;
  grabY: number;
  width: number;
  height: number;
  over: DropZone;
  /**
   * The prompt's chips as shown meanwhile. A chip of the prompt dragged out to be removed
   * stays in it, hidden: its element is the one the finger's touch events go to, and those
   * of an element taken out of the page don't reach the listeners that keep the page still.
   */
  order: ChipId[];
  /** A chip of the prompt over the chips that can be added: it's removed if dropped. */
  leaving: boolean;
}

/** The outcome of a drop, for `onDrop`. */
export interface ChipDrop {
  id: ChipId;
  from: DragFrom;
  over: DropZone;
  order: ChipId[];
}

/**
 * The drag state of the prompt editor. `chips` is the prompt's chips; `zoneAt` tells which
 * zone a point is over; `orderAt` the prompt's chips with the dragged one where the pointer is
 * (called while over the prompt). `onDrop` gets the drop of a chip that was picked up; a press
 * that never became a drag does nothing (a click on it still clicks).
 */
export function useChipDrag({
  chips,
  zoneAt,
  orderAt,
  onDrop,
}: {
  chips: ChipId[];
  zoneAt: (x: number, y: number) => DropZone;
  orderAt: (id: ChipId, x: number, y: number) => ChipId[];
  onDrop: (drop: ChipDrop) => void;
}) {
  const [drag, setDrag] = useState<ChipDrag | null>(null);
  const ref = useRef<ChipDrag | null>(null);
  const stop = useRef<(() => void) | null>(null);
  /** A drag just ended: the click that follows the release is not a click on the chip. */
  const dropped = useRef(false);
  /** The latest props, for the window listeners of a drag (which outlive a render). */
  const latest = useRef({ chips, zoneAt, orderAt, onDrop });
  useLayoutEffect(() => {
    latest.current = { chips, zoneAt, orderAt, onDrop };
  });

  const set = (next: ChipDrag | null) => {
    ref.current = next;
    setDrag(next);
  };

  /** Where the drag is now: the zone under the pointer and the prompt's chips meanwhile. */
  const follow = (d: ChipDrag, x: number, y: number): ChipDrag => {
    const { chips: list, zoneAt: zone, orderAt: at } = latest.current;
    const over = zone(x, y);
    // Over the chips that can be added, a chip of the prompt leaves it (dropped, it's removed).
    const leaving = over === 'palette' && d.from === 'chosen';
    let order: ChipId[];
    if (over === 'row') order = at(d.id, x, y);
    // Elsewhere a chip of the prompt keeps the place it was last dragged to; one being added
    // isn't in the prompt.
    else if (d.from === 'chosen') order = d.order;
    else order = list;
    return { ...d, x, y, over, order, leaving };
  };

  const end = (drop: boolean) => {
    const d = ref.current;
    stop.current?.();
    stop.current = null;
    set(null);
    if (!d?.active) return;
    dropped.current = true;
    setTimeout(() => {
      dropped.current = false;
    }, 0);
    if (drop) latest.current.onDrop({ id: d.id, from: d.from, over: d.over, order: d.order });
  };

  const begin = (e: PointerEvent<HTMLElement>, id: ChipId, from: DragFrom) => {
    if (e.button !== 0 || !e.isPrimary || ref.current) return;
    const box = e.currentTarget.getBoundingClientRect();
    const pointerId = e.pointerId;
    const touch = e.pointerType === 'touch';
    const start = { x: e.clientX, y: e.clientY };
    const pressed: ChipDrag = {
      id,
      from,
      pointerType: e.pointerType,
      active: false,
      x: e.clientX,
      y: e.clientY,
      grabX: e.clientX - box.left,
      grabY: e.clientY - box.top,
      width: box.width,
      height: box.height,
      over: null,
      order: latest.current.chips,
      leaving: false,
    };
    ref.current = pressed;
    const pickUp = (x: number, y: number) => {
      const d = ref.current;
      if (d && !d.active) set(follow({ ...d, active: true }, x, y));
    };
    const hold = touch ? setTimeout(() => pickUp(start.x, start.y), HOLD_MS) : undefined;

    const move = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const d = ref.current;
      if (!d) return;
      if (d.active) {
        set(follow(d, ev.clientX, ev.clientY));
        return;
      }
      const far = Math.hypot(ev.clientX - start.x, ev.clientY - start.y);
      // A finger moving before it held long enough is scrolling: let the page have it.
      if (touch) {
        if (far > HOLD_SLOP) end(false);
      } else if (far > MOVE_THRESHOLD) pickUp(ev.clientX, ev.clientY);
    };
    const up = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId === pointerId) end(true);
    };
    const cancel = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId === pointerId) end(false);
    };
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || !ref.current?.active) return;
      // Puts the chip back; the Escape isn't also for the settings around the editor.
      ev.preventDefault();
      ev.stopPropagation();
      end(false);
    };
    // Holding a chip doesn't open the context menu (or select text) on touch screens.
    const menu = (ev: Event) => {
      if (ref.current) ev.preventDefault();
    };
    const blur = () => end(false);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key, true);
    window.addEventListener('contextmenu', menu, true);
    window.addEventListener('blur', blur);
    stop.current = () => {
      clearTimeout(hold);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('contextmenu', menu, true);
      window.removeEventListener('blur', blur);
    };
  };

  // Unmounted mid-drag (e.g. the settings closed): stop listening.
  useEffect(
    () => () => {
      stop.current?.();
      stop.current = null;
      ref.current = null;
    },
    [],
  );

  /**
   * For the element around the chips: once a finger picked a chip up, moving it drags the
   * chip, not the page. The listener is there before a touch starts: the browser decides when
   * a touch starts whether it may scroll without asking the page, and a listener added on the
   * press would be too late (its `preventDefault` ignored).
   */
  const area = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    const touchMove = (ev: TouchEvent) => {
      if (ref.current?.active && ev.cancelable) ev.preventDefault();
    };
    el.addEventListener('touchmove', touchMove, { passive: false });
    return () => el.removeEventListener('touchmove', touchMove);
  }, []);

  /** Whether a click is the release of a drag (and so not a click on the chip). */
  const wasDrag = useCallback(() => dropped.current, []);

  return { drag: drag?.active ? drag : null, begin, wasDrag, area };
}
