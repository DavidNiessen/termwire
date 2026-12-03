// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Programs waiting for files to be closed: `termwire --wait FILE` on this device, and
 * `tw --wait FILE` in a terminal with shell integration (also over SSH). Each one waits for a
 * marker file in its machine's temp folder to go away; once every file it opened is closed
 * (or the vault locks), the marker is deleted on that machine and the program carries on.
 */
import { create } from 'zustand';

import { commands, type FsSource } from '@/lib/ipc';

import { docKey, sameSource, useEditor } from './store';

/** File names of markers (see `launch/wait.rs`); nothing else is ever deleted. */
const MARKER_NAME = /^termwire-wait-[A-Za-z0-9]{8,64}$/;

interface Waiter {
  source: FsSource;
  marker: string;
  docs: Set<string>;
}

interface WaitState {
  /** Documents a program is waiting for. */
  waiting: Record<string, true>;
}

export const useWaiting = create<WaitState>()(() => ({ waiting: {} }));

let waiters: Waiter[] = [];
let unsubscribe: (() => void) | null = null;

/** Whether `marker` is the path of a marker file. */
export function isMarker(marker: string): boolean {
  const name = marker.split(/[\\/]/).pop() ?? '';
  return MARKER_NAME.test(name);
}

function syncWaiting(): void {
  const waiting: Record<string, true> = {};
  for (const w of waiters) for (const d of w.docs) waiting[d] = true;
  useWaiting.setState({ waiting });
}

function release(w: Waiter): void {
  if (!isMarker(w.marker)) return;
  void commands.fsRemove(w.source, w.marker, false).catch(() => undefined);
}

function check(): void {
  const docs = useEditor.getState().docs;
  const done: Waiter[] = [];
  waiters = waiters.flatMap((w) => {
    for (const d of [...w.docs]) if (!(d in docs)) w.docs.delete(d);
    if (w.docs.size > 0) return [w];
    done.push(w);
    return [];
  });
  if (done.length === 0) return;
  done.forEach(release);
  syncWaiting();
  if (waiters.length === 0) {
    unsubscribe?.();
    unsubscribe = null;
  }
}

/**
 * Deletes `marker` on `source` once the files at `paths` (opened in the editor) are closed.
 * A marker that does not look like one is ignored.
 */
export function waitForClose(source: FsSource, marker: string, paths: string[]): void {
  if (!isMarker(marker)) return;
  if (paths.length === 0) {
    release({ source, marker, docs: new Set() });
    return;
  }
  const existing = waiters.find((w) => w.marker === marker && sameSource(w.source, source));
  const docs = paths.map((path) => docKey({ source, path }));
  if (existing) docs.forEach((d) => existing.docs.add(d));
  else waiters.push({ source, marker, docs: new Set(docs) });
  syncWaiting();
  unsubscribe ??= useEditor.subscribe((s, prev) => {
    if (s.docs !== prev.docs) check();
  });
  // A file that could not be opened is gone already.
  queueMicrotask(check);
}

/** Lets every waiting program go (vault lock: the files close). */
export function releaseAll(): void {
  waiters.forEach(release);
  waiters = [];
  unsubscribe?.();
  unsubscribe = null;
  useWaiting.setState({ waiting: {} });
}
