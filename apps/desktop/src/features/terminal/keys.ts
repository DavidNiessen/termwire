// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * macOS line-editing keys, as in Terminal.app, iTerm2 and Warp: ⌘←/⌘→ jump to the start or end
 * of the line, ⌥←/⌥→ move by word, ⌘⌫ deletes to the start of the line and ⌥⌫ deletes a
 * word. The sequences are the emacs-mode bindings that bash, zsh and fish understand.
 */
export function macEditingKeys(e: KeyboardEvent): string | null {
  if (e.type !== 'keydown' || e.ctrlKey || e.shiftKey) return null;
  if (e.metaKey && !e.altKey) {
    switch (e.key) {
      case 'ArrowLeft':
        return '\x01'; // beginning-of-line
      case 'ArrowRight':
        return '\x05'; // end-of-line
      case 'Backspace':
        return '\x15'; // unix-line-discard
      default:
        return null;
    }
  }
  if (e.altKey && !e.metaKey) {
    switch (e.key) {
      case 'ArrowLeft':
        return '\x1bb'; // backward-word
      case 'ArrowRight':
        return '\x1bf'; // forward-word
      case 'Backspace':
        return '\x17'; // unix-word-rubout
      default:
        return null;
    }
  }
  return null;
}

/** What a clipboard key does in the terminal: copy the selection, paste, or nothing. */
export type ClipboardKey = 'copy' | 'paste' | null;

/** The letter of a key press, from the layout's character or else the physical key. */
function letterOf(e: Pick<KeyboardEvent, 'key' | 'code'>): string {
  if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase();
  return /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : '';
}

/**
 * Clipboard keys, as in Windows Terminal: outside macOS, Ctrl+C copies when text is selected
 * (and only then; otherwise it reaches the shell as ^C to interrupt), Ctrl+Shift+C copies too,
 * and Ctrl+V pastes. On macOS ⌘C copies and ⌘V is the browser's own paste, so Ctrl+C always
 * interrupts.
 */
export function clipboardKey(
  e: Pick<KeyboardEvent, 'type' | 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  apple: boolean,
  hasSelection: boolean,
): ClipboardKey {
  if (e.type !== 'keydown' || e.altKey) return null;
  const letter = letterOf(e);
  if (apple) {
    if (letter !== 'c' || !hasSelection) return null;
    // ⌘C (and ⌘⇧C); ⌃⇧C copies as well, plain ⌃C never does.
    if (e.metaKey && !e.ctrlKey) return 'copy';
    return e.ctrlKey && e.shiftKey ? 'copy' : null;
  }
  if (!e.ctrlKey || e.metaKey) return null;
  if (letter === 'c') return hasSelection ? 'copy' : null;
  // Ctrl+Shift+V is the Paste shortcut (Settings → Shortcuts).
  if (letter === 'v' && !e.shiftKey) return 'paste';
  return null;
}
