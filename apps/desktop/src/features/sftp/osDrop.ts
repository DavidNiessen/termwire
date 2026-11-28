// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Files and folders dropped from the operating system (Explorer, Finder, file managers).
 * Tauri reports them as webview drag-drop events with absolute paths and a position in
 * physical pixels; this module maps the position to a pane or folder and queues the upload.
 */
import { getCurrentWebview, type DragDropEvent } from '@tauri-apps/api/webview';

import { copyInto, LOCAL } from './actions';
import {
  dropTargetAt,
  fsKey,
  physicalToClient,
  useDnd,
  validateDrop,
  type DropOp,
  type DropTarget,
} from './dnd';
import { useSftpStore } from './store';

/** Resolves where OS files at a viewport point would go. */
export function resolveOsDrop(
  paths: readonly string[],
  x: number,
  y: number,
): { target: DropTarget | null; op: DropOp | null } {
  const target = dropTargetAt(x, y);
  if (!target) return { target: null, op: null };
  const pane = useSftpStore.getState()[target.side];
  if (!pane) return { target: null, op: null };
  const op = validateDrop(
    { side: 'os', fsKey: 'local', paths },
    target.side,
    fsKey(pane),
    target.path,
  );
  return { target, op };
}

/**
 * Handles one Tauri drag-drop event. Returns the upload promise for `drop` events that hit a
 * valid target (for tests), otherwise `null`.
 */
export function handleOsDragEvent(
  ev: DragDropEvent,
  devicePixelRatio = window.devicePixelRatio,
): Promise<boolean> | null {
  if (ev.type === 'leave') {
    useDnd.setState({ os: null });
    return null;
  }
  // An in-app drag never produces OS events, but be defensive.
  if (useDnd.getState().drag) return null;
  const paths = ev.type === 'over' ? (useDnd.getState().os?.paths ?? []) : ev.paths;
  const { x, y } = physicalToClient(ev.position, devicePixelRatio);
  const hit = resolveOsDrop(paths, x, y);
  if (ev.type !== 'drop') {
    useDnd.setState({ os: { paths: [...paths], ...hit } });
    return null;
  }
  useDnd.setState({ os: null });
  const pane = hit.target ? useSftpStore.getState()[hit.target.side] : null;
  if (!hit.target || !hit.op || !pane || paths.length === 0) return null;
  return copyInto(LOCAL, [...paths], pane, hit.target.path);
}

/** Subscribes to OS drops on the current webview; returns the unsubscribe function. */
export function listenOsDrops(): () => void {
  let unlisten: (() => void) | null = null;
  let disposed = false;
  try {
    void getCurrentWebview()
      .onDragDropEvent((e) => void handleOsDragEvent(e.payload))
      .then((u) => {
        if (disposed) u();
        else unlisten = u;
      })
      .catch(() => undefined);
  } catch {
    // Not running inside Tauri (plain browser without the mock).
  }
  return () => {
    disposed = true;
    unlisten?.();
    useDnd.setState({ os: null });
  };
}
