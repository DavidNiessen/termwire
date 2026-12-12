// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * What Esc does at an empty shell prompt, where the shell has no use for it: nothing, unless a
 * window sets a handler (the quick terminal hides, see `QuickApp.tsx`). The terminal asks only
 * when shell integration says the shell waits for a command, nothing is typed, no full-screen
 * program runs and none of Termwire's lists or panels took the key, so vim, less, a REPL or a
 * command being edited keep their Esc.
 */
type Handler = () => boolean;

let handler: Handler | null = null;

/** Sets what Esc at an empty prompt does (`true`: it was used); returns the undo. */
export function setIdleEscapeHandler(fn: Handler): () => void {
  handler = fn;
  return () => {
    if (handler === fn) handler = null;
  };
}

/** Runs the handler for Esc at an empty prompt; `false` when there is none or it passed. */
export function idleEscape(): boolean {
  return handler?.() ?? false;
}

/** Whether the shell waits at an empty prompt (`phase` and `line` from shell integration). */
export function atEmptyPrompt(
  phase: string,
  line: string | null | undefined,
  fullScreen: boolean,
): boolean {
  return phase === 'input' && line === '' && !fullScreen;
}
