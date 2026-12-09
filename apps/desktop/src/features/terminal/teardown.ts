// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Disposing closed terminals after the window has shown them gone.
 *
 * Disposing an xterm instance is slow where it drew with the GPU: its WebGL renderer loses its
 * context on purpose (`WEBGL_lose_context`), which waits for the GPU process and took about
 * 140 ms per terminal in a software-rendered webview, all of it between Ctrl+W and the tab
 * disappearing. Its tab and its session are gone at once (the terminal is out of the page, out
 * of the registry and its session closed); only the instance itself is disposed a moment later,
 * one per frame so keys pressed meanwhile are not held up.
 *
 * At most `PENDING_TEARDOWNS` wait: closing more at once (closing many tabs, locking the vault)
 * disposes the oldest straight away, so the WebGL contexts of closed terminals and those of the
 * terminals drawing with the GPU stay under what a webview keeps (see `gpuRenderers.ts`).
 */

/** The most closed terminals waiting to be disposed. */
export const PENDING_TEARDOWNS = 4;

const pending: (() => void)[] = [];
/** The frame, then the task, the next disposal waits for (`null`: none is scheduled). */
let frame: number | null = null;
let task: ReturnType<typeof setTimeout> | null = null;

/** Runs `fn` safely: one failing disposal does not keep the others from running. */
function run(fn: () => void): void {
  try {
    fn();
  } catch (e) {
    console.error('disposing a terminal failed', e);
  }
}

function next(): void {
  task = null;
  const fn = pending.shift();
  if (fn) run(fn);
  if (pending.length > 0) schedule();
}

/** After the next frame is painted (the closed tab is gone on screen). */
function schedule(): void {
  if (frame !== null || task !== null) return;
  frame = requestAnimationFrame(() => {
    frame = null;
    task = setTimeout(next, 0);
  });
}

/** Disposes a closed terminal (`dispose`) once the window has painted without it. */
export function disposeSoon(dispose: () => void): void {
  pending.push(dispose);
  while (pending.length > PENDING_TEARDOWNS) {
    const oldest = pending.shift();
    if (oldest) run(oldest);
  }
  schedule();
}

/** Disposes every closed terminal still waiting, now (tests). */
export function flushTeardowns(): void {
  if (frame !== null) cancelAnimationFrame(frame);
  if (task !== null) clearTimeout(task);
  frame = null;
  task = null;
  while (pending.length > 0) {
    const fn = pending.shift();
    if (fn) run(fn);
  }
}
