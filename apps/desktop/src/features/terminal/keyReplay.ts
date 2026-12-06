// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A key the terminal handles again, later: a key that waited until output it may depend on was
 * parsed (see `keyOrder.ts`) goes through the terminal's own keydown handling then, the app's
 * key handler first, so it means and sends exactly what it would have, only decided later.
 *
 * xterm.js has no public way to handle a key again; its core's keydown handler is used, with
 * what it notes about the key being down kept as it was (the real key may be up by now). Should
 * xterm.js no longer have it, keys are not held back at all (`null`).
 */
import type { Terminal } from '@xterm/xterm';

interface KeyHandling {
  _keyDown: (e: KeyboardEvent) => boolean | undefined;
  _keyDownSeen: boolean;
  _keyDownHandled: boolean;
}

/** Handles keydown `e` again in `term` (its app key handler first), or `null` if it cannot. */
export function keyReplay(term: Terminal): ((e: KeyboardEvent) => void) | null {
  const core = (term as unknown as { _core?: Partial<KeyHandling> })._core;
  if (!core || typeof core._keyDown !== 'function') return null;
  const handling = core as KeyHandling;
  return (e) => {
    const seen = handling._keyDownSeen;
    const handled = handling._keyDownHandled;
    try {
      handling._keyDown(e);
    } finally {
      handling._keyDownSeen = seen;
      handling._keyDownHandled = handled;
    }
  };
}

/**
 * The platform as xterm.js tells it (from `navigator.platform`), which decides how it reads
 * Option and AltGr.
 */
export function keyPlatform(): { mac: boolean; windows: boolean } {
  const p = typeof navigator === 'undefined' ? '' : navigator.platform;
  return {
    mac: ['Macintosh', 'MacIntel', 'MacPPC', 'Mac68K'].includes(p),
    windows: ['Windows', 'Win16', 'Win32', 'WinCE'].includes(p),
  };
}
