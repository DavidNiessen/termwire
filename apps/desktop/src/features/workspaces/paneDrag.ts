// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Dragging tabs and panes with pointer events (HTML5 drag and drop does not fire inside the
 * Windows webview while the window accepts file drops).
 *
 * - A tab or pane dropped on the tab bar goes there: a tab is reordered, a pane leaves its
 *   split and becomes a tab of its own.
 * - Dropped on an edge of a pane in the visible tab, it is placed on that side of the pane;
 *   on the centre of a pane, the two swap places.
 * - Hovering over another tab for a moment shows that tab, so you can drop into it.
 *
 * Terminals and file explorers (and whole splits of them) go into splits; editors and logs do
 * not. Drop targets are found by DOM attributes: `data-tab-strip` on the tab bar, `data-tab-id`
 * on its tabs, and `data-drop-tab` / `data-drop-pane` on panes (and on a plain terminal or file
 * explorer tab).
 */
import type { PointerEvent as ReactPointerEvent } from 'react';
import { create } from 'zustand';

import { newId } from '@/lib/ipc';
import { isPaneTab, useApp } from '@/stores/app';

import { focusPaneElement } from './paneFocus';
import { MAX_PANES, dropPreview, dropZoneAt, type DropZone, type Rect } from './paneTree';

export type DragSource =
  | { kind: 'tab'; id: string; title: string }
  | { kind: 'pane'; id: string; wsId: string; title: string };

export type DropTarget =
  | { kind: 'pane'; tabId: string; paneId: string; zone: DropZone; rect: Rect }
  | { kind: 'tabbar'; beforeId: string | null; rect: Rect };

interface DragState {
  source: DragSource | null;
  x: number;
  y: number;
  target: DropTarget | null;
}

export const usePaneDrag = create<DragState>()(() => ({
  source: null,
  x: 0,
  y: 0,
  target: null,
}));

/** Pointer travel before a press becomes a drag, in pixels. */
const THRESHOLD = 6;
/** How long hovering over a tab shows it, in milliseconds. */
const SPRING_DELAY = 550;

let suppressClickUntil = 0;

/** Whether a click should be ignored because it ended a drag. */
export function endedDrag(): boolean {
  return performance.now() < suppressClickUntil;
}

const toRect = (r: DOMRect): Rect => ({ x: r.left, y: r.top, width: r.width, height: r.height });
const inside = (r: DOMRect, x: number, y: number) =>
  x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;

/** How many panes `source` would add to a split. */
function paneCount(source: DragSource): number {
  if (source.kind === 'pane') return 1;
  const tab = useApp.getState().tabs.find((t) => t.id === source.id);
  return tab?.kind === 'workspace' ? tab.panes.length : 1;
}

function tabBarTarget(x: number, y: number): (DropTarget & { kind: 'tabbar' }) | null {
  const strip = document.querySelector<HTMLElement>('[data-tab-strip]');
  if (!strip) return null;
  const r = strip.getBoundingClientRect();
  // The empty title bar after the tabs counts too (it means "last").
  const bar = strip.closest('header')?.getBoundingClientRect() ?? r;
  if (y < bar.top || y > bar.bottom || x < r.left - 12 || x > bar.right) return null;
  const tabs = [...strip.querySelectorAll<HTMLElement>('[data-tab-id]')];
  let beforeId: string | null = null;
  let edge = r.left;
  for (const el of tabs) {
    const tr = el.getBoundingClientRect();
    if (x < tr.left + tr.width / 2) {
      beforeId = el.dataset.tabId ?? null;
      edge = tr.left - 2;
      break;
    }
    edge = tr.right + 2;
  }
  return { kind: 'tabbar', beforeId, rect: { x: edge - 1, y: r.top + 6, width: 2, height: 20 } };
}

function paneTarget(x: number, y: number, source: DragSource): DropTarget | null {
  const { tabs, activeTab } = useApp.getState();
  // Only terminals, file explorers and splits go into a split (not editors or logs).
  const moving = source.kind === 'tab' ? tabs.find((t) => t.id === source.id) : undefined;
  if (source.kind === 'tab' && !isPaneTab(moving) && moving?.kind !== 'workspace') return null;
  for (const el of document.querySelectorAll<HTMLElement>('[data-drop-pane]')) {
    const tabId = el.dataset.dropTab ?? '';
    const paneId = el.dataset.dropPane ?? '';
    if (tabId !== activeTab) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || !inside(r, x, y)) continue;
    // Not onto itself (a tab over its own content, a pane over itself).
    if (source.id === tabId || source.id === paneId) return null;
    const tab = tabs.find((t) => t.id === tabId);
    const split = tab?.kind === 'workspace';
    const sameSplit = source.kind === 'pane' && source.wsId === tabId;
    const count = split ? tab.panes.length : 1;
    if (!sameSplit && count + paneCount(source) > MAX_PANES) return null;
    let zone = dropZoneAt(toRect(r), x, y);
    // A plain tab has nothing to swap with: its centre splits it to the right.
    if (zone === 'center' && !split) zone = 'right';
    return { kind: 'pane', tabId, paneId, zone, rect: dropPreview(toRect(r), zone) };
  }
  return null;
}

/** The tab under the pointer in the tab bar, if any (for showing it after a moment). */
function hoveredTab(x: number, y: number): string | null {
  for (const el of document.querySelectorAll<HTMLElement>('[data-tab-strip] [data-tab-id]')) {
    if (inside(el.getBoundingClientRect(), x, y)) return el.dataset.tabId ?? null;
  }
  return null;
}

function drop(source: DragSource, target: DropTarget): void {
  const s = useApp.getState();
  if (target.kind === 'tabbar') {
    if (source.kind === 'tab') s.placeTab(source.id, target.beforeId);
    else s.detachPane(source.wsId, source.id, target.beforeId);
  } else {
    s.dropOnPane(source.id, target.tabId, target.paneId, target.zone, newId());
  }
  // Keyboard input follows what was moved.
  const after = useApp.getState();
  const moved = after.tabs.find((t) => t.id === source.id);
  const focus = moved?.kind === 'workspace' ? moved.focused : source.id;
  requestAnimationFrame(() => {
    if (focus) focusPaneElement(focus);
  });
}

/**
 * Starts tracking a press on a tab or pane header; it becomes a drag once the pointer moves a
 * few pixels. Presses on buttons and inputs inside the element are left alone.
 */
export function startDrag(e: ReactPointerEvent<HTMLElement>, source: DragSource): void {
  if (e.button !== 0 || e.pointerType === 'touch') return;
  const hit = e.target as HTMLElement;
  if (hit.closest('button, input, [role="separator"]') && hit !== e.currentTarget) return;
  const el = e.currentTarget;
  const pointerId = e.pointerId;
  const startX = e.clientX;
  const startY = e.clientY;
  let dragging = false;
  let spring: { id: string; timer: ReturnType<typeof setTimeout> } | null = null;

  const clearSpring = () => {
    if (spring) clearTimeout(spring.timer);
    spring = null;
  };
  const end = () => {
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', up, true);
    window.removeEventListener('pointercancel', cancel, true);
    window.removeEventListener('keydown', key, true);
    clearSpring();
    if (dragging) {
      suppressClickUntil = performance.now() + 250;
      document.body.style.removeProperty('cursor');
      document.body.style.removeProperty('user-select');
      try {
        el.releasePointerCapture(pointerId);
      } catch {
        // The element may be gone (e.g. a pane that moved).
      }
    }
    usePaneDrag.setState({ source: null, target: null });
  };
  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    if (!dragging) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < THRESHOLD) return;
      dragging = true;
      document.body.style.cursor = 'grabbing';
      document.body.style.userSelect = 'none';
      try {
        el.setPointerCapture(pointerId);
      } catch {
        // Capture is only a nicety: it keeps terminals from seeing the drag.
      }
    }
    const { clientX: x, clientY: y } = ev;
    const target = tabBarTarget(x, y) ?? paneTarget(x, y, source);
    usePaneDrag.setState({ source, x, y, target });
    // Hovering over another tab shows it after a moment.
    const over = target?.kind === 'tabbar' ? hoveredTab(x, y) : null;
    if (over !== spring?.id) {
      clearSpring();
      if (over && over !== useApp.getState().activeTab && over !== source.id) {
        spring = {
          id: over,
          timer: setTimeout(() => useApp.getState().activate(over), SPRING_DELAY),
        };
      }
    }
  };
  const up = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    const { target } = usePaneDrag.getState();
    const wasDragging = dragging;
    end();
    if (wasDragging && target) drop(source, target);
  };
  const cancel = () => end();
  const key = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape' && dragging) {
      ev.preventDefault();
      ev.stopPropagation();
      end();
    }
  };
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', cancel, true);
  window.addEventListener('keydown', key, true);
}
