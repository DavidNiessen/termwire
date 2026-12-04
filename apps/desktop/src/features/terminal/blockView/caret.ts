// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Hiding the terminal's caret where block rendering does not want it (see `BlockView.caretHidden`),
 * without touching what the shell asked for.
 *
 * xterm.js draws its cursor unless the program hid it (`CSI ?25l`), and has no way of its own to
 * hide it otherwise. Both of its renderers (WebGL and DOM) ask its core service whether the cursor
 * is hidden each time they draw it: that flag becomes "the program hid it, or `hidden()` says so",
 * so the renderers ask `hidden()` in the very frame they draw, and the program's `?25l`/`?25h` keep
 * working as before (a reset too). Should xterm.js no longer have the flag, nothing changes.
 */
import type { Terminal } from '@xterm/xterm';

interface CursorFlag {
  isCursorHidden: boolean;
}

function coreService(term: Terminal): CursorFlag | null {
  const core = (term as unknown as { _core?: { coreService?: CursorFlag } })._core;
  const service = core?.coreService;
  return service && typeof service.isCursorHidden === 'boolean' ? service : null;
}

/** What the programs in patched terminals asked for (see `programHidesCaret`). */
const asked = new WeakMap<Terminal, () => boolean>();

/** Hides the caret while `hidden()` holds; returns the undo. */
export function hideCaretWhen(term: Terminal, hidden: () => boolean): () => void {
  const service = coreService(term);
  if (!service) return () => undefined;
  // What the program asked for (`CSI ?25l` / `?25h`).
  let program = service.isCursorHidden;
  asked.set(term, () => program);
  Object.defineProperty(service, 'isCursorHidden', {
    configurable: true,
    enumerable: true,
    get: () => program || hidden(),
    set: (value: boolean) => {
      program = value;
    },
  });
  return () => {
    asked.delete(term);
    Object.defineProperty(service, 'isCursorHidden', {
      configurable: true,
      enumerable: true,
      writable: true,
      value: program,
    });
  };
}

/** Whether the terminal's caret is hidden now, by the program or by `hideCaretWhen` (tests). */
export function caretHidden(term: Terminal): boolean {
  return coreService(term)?.isCursorHidden ?? false;
}

/** Whether the program hid the cursor (`CSI ?25l`), whatever else hides the caret. */
export function programHidesCaret(term: Terminal): boolean {
  return asked.get(term)?.() ?? coreService(term)?.isCursorHidden ?? false;
}
