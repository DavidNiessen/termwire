// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Keys that belong to what runs in a terminal rather than to the app.
 *
 * Outside Apple platforms the app's shortcuts use Ctrl, and so do shells: Ctrl+W deletes a
 * word, Ctrl+K the rest of the line, Ctrl+T swaps characters (fzf: pick a file), Ctrl+J is
 * Enter. While a terminal has focus such a key goes to the terminal, never to an app shortcut
 * bound to it; every app action keeps a Ctrl+Shift key (or one with ⌘ on Apple platforms) that
 * works there too.
 *
 * - In a full-screen program (vim, tmux, less, htop…: the terminal's alternate screen) every
 *   control key (Ctrl with a letter or `[ \ ] /` and Space) and every Alt+letter goes to it.
 * - At a POSIX shell (bash, zsh, fish; readline's and zle's Emacs keys) the editing keys go to
 *   it, except Ctrl+W: it closes the tab, as in every other tab of the app (Ctrl+Backspace
 *   deletes a word instead). PowerShell (PSReadLine's Windows keys) and cmd leave Ctrl+K/T/J
 *   free too, so there the app keeps them.
 * - The terminal's own features stay on their keys (Ctrl+F finds, Ctrl+R the history, Ctrl+B
 *   the project explorer at a prompt): those work only where they make sense and step aside in
 *   full-screen programs.
 *
 * On Apple platforms the app's shortcuts use ⌘, which never reaches the terminal.
 */

export interface TerminalKeyContext {
  /** An Apple platform (the app's keys use ⌘). */
  apple: boolean;
  /** A full-screen program runs (alternate screen). */
  fullScreen: boolean;
  /** The shell reads POSIX (readline/zle) keys: not PowerShell or cmd. */
  posix: boolean;
}

/**
 * Ctrl+<letter> keys a POSIX shell edits with (Emacs keys of readline and zle). Not Ctrl+W
 * (unix-word-rubout): it closes the tab, and Ctrl+Backspace sends it instead.
 */
const SHELL_CTRL = new Set('abdefhjklnprtuy'.split(''));
/** Alt+<letter> keys a POSIX shell edits with (words, last argument, fzf's Alt+C). */
const SHELL_ALT = new Set('bcdflntuy.'.split(''));
/** Ctrl with these (not letters) sends a control character: Esc, FS, GS, NUL, US. */
const CONTROL_CODES: Record<string, string> = {
  BracketLeft: '[',
  Backslash: '\\',
  BracketRight: ']',
  Space: ' ',
  Slash: '/',
};

/** The letter or symbol of `e`'s physical key, if it is one a control or meta key uses. */
function baseKey(e: KeyboardEvent): string | null {
  if (e.code.startsWith('Key')) return e.code.slice(3).toLowerCase();
  if (e.code === 'Period') return '.';
  return CONTROL_CODES[e.code] ?? null;
}

/** Whether `e` is a control key: Ctrl (no Alt, Shift or ⌘) with a letter or `[ \ ] /` Space. */
function controlKey(e: KeyboardEvent): string | null {
  if (!e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return null;
  const k = baseKey(e);
  return k === '.' ? null : k;
}

/** Whether `e` is a meta key: Alt (no Ctrl or ⌘) with a letter or `.`, or Alt+Backspace. */
function metaKey(e: KeyboardEvent): string | null {
  if (!e.altKey || e.ctrlKey || e.metaKey) return null;
  if (e.key === 'Backspace') return 'backspace';
  const k = baseKey(e);
  return k !== null && /^[a-z.]$/.test(k) ? k : null;
}

/** Whether key `e` belongs to the program in the terminal (see the module comment). */
export function programKeeps(e: KeyboardEvent, ctx: TerminalKeyContext): boolean {
  if (ctx.apple || e.metaKey) return false;
  const ctrl = controlKey(e);
  const alt = metaKey(e);
  if (ctx.fullScreen) return ctrl !== null || alt !== null;
  if (!ctx.posix) return false;
  if (ctrl !== null) return SHELL_CTRL.has(ctrl) || ctrl === '/';
  if (alt !== null) return alt === 'backspace' || SHELL_ALT.has(alt);
  return false;
}

/**
 * Whether binding `keys` (as in `shortcuts.ts`) is a key a POSIX shell or a full-screen program
 * takes outside Apple platforms, so that it does not reach an app shortcut from a terminal.
 */
export function bindingIsShellKey(keys: string, apple: boolean): boolean {
  if (apple) return false;
  const parts = keys.split('+');
  const key = parts.pop()?.toLowerCase() ?? '';
  const mods = new Set(parts.map((p) => p.toLowerCase()));
  const ctrl = mods.has('mod') || mods.has('ctrl');
  const alt = mods.has('alt');
  if (mods.has('shift')) return false;
  if (ctrl && !alt) return /^[a-z]$/.test(key) || ['[', '\\', ']', '/', 'space'].includes(key);
  if (alt && !ctrl) return /^[a-z.]$/.test(key) || key === 'backspace';
  return false;
}
