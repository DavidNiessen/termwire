// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Drag and drop for the file browser.
 *
 * In-app drags use pointer events, not HTML5 drag and drop: with Tauri's native drag-drop
 * handling enabled (`dragDropEnabled`, needed to receive files dropped from Explorer, Finder or
 * a file manager together with their absolute paths), WebView2 on Windows never delivers HTML5
 * `dragover`/`drop` events to the page. Files dropped from the OS arrive as Tauri webview
 * drag-drop events instead, with a position in physical pixels that is mapped to the element
 * under it. Both kinds of drop resolve their target the same way: the innermost element with a
 * `data-drop-path` (a folder row, a breadcrumb or the pane itself) inside a `data-drop-side`
 * pane of a `data-explorer-tab` (only the visible tab's panes are under the pointer).
 */
import { create } from 'zustand';

import type { FileEntry } from '@/lib/ipc';

import { isSameOrInside, isWindowsPath, parentDir, samePath } from './paths';
import type { PaneSource, Side } from './store';

export type { Side } from './store';

export interface DragItem {
  path: string;
  name: string;
  kind: FileEntry['kind'];
}

/** A pane of a file explorer tab. */
export interface PaneRef {
  tabId: string;
  side: Side;
}

/** Where a drop lands: a directory in one of the panes. */
export interface DropTarget extends PaneRef {
  path: string;
}

/** A move (rename on the same file system) or a copy through the transfer queue. */
export type DropOp = 'move' | 'copy';

export interface DropSource {
  /** Pane the items come from; `'os'` for files dropped from the operating system. */
  pane: PaneRef | 'os';
  /** Identifies the file system (`'local'` or a host id). */
  fsKey: string;
  paths: readonly string[];
}

export function fsKey(source: PaneSource): string {
  return source.kind === 'local' ? 'local' : `host:${source.hostId}`;
}

/**
 * What dropping `from` onto directory `dir` of file system `toFsKey` in pane `to` does, or
 * `null` when the drop is not allowed: a folder onto itself or into one of its subfolders, or
 * items onto the folder they are already in. Within a pane it moves; anything else copies.
 */
export function validateDrop(
  from: DropSource,
  to: PaneRef,
  toFsKey: string,
  dir: string,
): DropOp | null {
  if (!dir || from.paths.length === 0) return null;
  const sameFs = from.fsKey === toFsKey;
  if (sameFs) {
    if (from.paths.some((p) => isSameOrInside(p, dir))) return null;
    const parents = from.paths.map(parentDir);
    if (parents.every((p) => p !== null && samePath(p, dir))) return null;
  }
  const samePane = from.pane !== 'os' && from.pane.tabId === to.tabId && from.pane.side === to.side;
  return samePane && sameFs ? 'move' : 'copy';
}

/** The drop target an element belongs to (innermost `data-drop-path`). */
export function dropTargetFromElement(el: Element | null): DropTarget | null {
  const target = el?.closest<HTMLElement>('[data-drop-path]');
  const pane = el?.closest<HTMLElement>('[data-drop-side]');
  const tabId = pane?.closest<HTMLElement>('[data-explorer-tab]')?.dataset.explorerTab;
  const side = pane?.dataset.dropSide;
  const path = target?.dataset.dropPath;
  if (!target || !pane || !pane.contains(target) || !path || !tabId) return null;
  if (side !== 'left' && side !== 'right') return null;
  return { tabId, side, path };
}

/** The drop target under a viewport point (CSS pixels). */
export function dropTargetAt(x: number, y: number): DropTarget | null {
  return dropTargetFromElement(document.elementFromPoint(x, y));
}

/** Converts a Tauri drag-drop position (physical pixels) to CSS pixels. */
export function physicalToClient(
  position: { x: number; y: number },
  devicePixelRatio: number,
): { x: number; y: number } {
  const dpr = devicePixelRatio > 0 ? devicePixelRatio : 1;
  return { x: position.x / dpr, y: position.y / dpr };
}

/** Names in `names` that already exist in a directory listing. */
export function findConflicts(
  names: readonly string[],
  existing: readonly string[],
  caseInsensitive: boolean,
): string[] {
  const norm = (n: string) => (caseInsensitive ? n.toLowerCase() : n);
  const have = new Set(existing.map(norm));
  return names.filter((n) => have.has(norm(n)));
}

/** Whether names in `dir` (of file system `key`) compare case-insensitively. */
export function caseInsensitiveDir(key: string, dir: string): boolean {
  return key === 'local' && isWindowsPath(dir);
}

/** Pixels the pointer must travel before a press becomes a drag. */
export const DRAG_THRESHOLD = 5;

interface DndState {
  /** An in-app drag in progress. */
  drag: {
    source: PaneSource;
    pane: PaneRef;
    items: DragItem[];
    x: number;
    y: number;
    target: DropTarget | null;
    op: DropOp | null;
  } | null;
  /** Files from the OS hovering over the window. */
  os: { paths: string[]; target: DropTarget | null; op: DropOp | null } | null;
}

export const useDnd = create<DndState>()(() => ({ drag: null, os: null }));

/** The target currently highlighted (valid drops only). */
export function activeDrop(s: DndState): (DropTarget & { op: DropOp }) | null {
  const cur = s.drag ?? s.os;
  return cur?.target && cur.op ? { ...cur.target, op: cur.op } : null;
}
