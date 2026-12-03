// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Which bells are worth showing. A line editor (bash's readline, zsh's ZLE, fish) rings the bell
 * when a key has nothing to do: Backspace on an empty line, → at its end, Tab without a
 * completion. That beep answers the key just pressed, it is not a notification: a bell that
 * comes right after such a key at the prompt is left out. Bells of running programs
 * (`printf '\a'`, a background job, a build that is done) ring as set.
 */

/**
 * How long after a line-editing key its bell can still come (the shell answers through the
 * connection: over a slow SSH link, a moment later).
 */
export const EDIT_BELL_MS = 500;

/**
 * Keys a line editor answers with the bell when they cannot do anything: Backspace and Delete
 * (also by word), the arrows, Home/End, Page Up/Down, Tab, and Ctrl+W/U/K/H. With modifiers
 * too (`ESC [ 1 ; 5 D` is Ctrl+←).
 */
export function isLineEditKey(data: string): boolean {
  switch (data) {
    case '\x7f': // Backspace
    case '\b': // Backspace (Ctrl+H, Windows), Ctrl+Backspace
    case '\x1b\x7f': // Alt+Backspace
    case '\x1b\b':
    case '\t': // Tab (completion)
    case '\x1b[Z': // Shift+Tab
    case '\x17': // Ctrl+W
    case '\x15': // Ctrl+U
    case '\x0b': // Ctrl+K
      return true;
  }
  if (!data.startsWith('\x1b')) return false;
  const seq = data.slice(1);
  return (
    // Arrows, Home/End (CSI or SS3 form, with or without modifiers).
    /^(?:\[(?:1;\d+)?|O)[ABCDHF]$/.test(seq) ||
    // Home, Insert, Delete, End, Page Up/Down as `ESC [ n ~`, with or without modifiers.
    /^\[[1-8](?:;\d+)?~$/.test(seq) ||
    // Alt+b / Alt+f / Alt+d (by word).
    /^[bfd]$/.test(seq)
  );
}

/**
 * Remembers the last line-editing key typed at the prompt and tells whether a bell is its
 * answer. `now` is in milliseconds (`Date.now()`).
 */
export class EditBellFilter {
  private lastKey = -Infinity;

  /**
   * A key went to the shell; `atPrompt`: no command runs (the line editor reads it). Any other
   * key (Enter running a command that rings, say) lets the next bell ring again.
   */
  noteKey(data: string, atPrompt: boolean, now: number): void {
    this.lastKey = atPrompt && isLineEditKey(data) ? now : -Infinity;
  }

  /** `true` when a bell at `now` is the line editor answering a key that had nothing to do. */
  fromLineEditor(now: number): boolean {
    return now - this.lastKey <= EDIT_BELL_MS;
  }
}
