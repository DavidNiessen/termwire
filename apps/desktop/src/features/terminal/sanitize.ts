// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Cleaning text before it is typed into a terminal or written to its screen. Text from
 * suggestions, history, the clipboard or a server can hold control characters: a carriage
 * return runs what is on the line, an escape sequence redraws the screen or ends bracketed
 * paste early.
 */

/* eslint-disable no-control-regex */
/** C0 controls, DEL and C1 controls. */
const CONTROLS = /[\x00-\x1f\x7f-\x9f]/g;
/** The same, except tab, line feed and carriage return. */
const CONTROLS_BUT_LINES = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;
/** Bracketed paste start and end marks. */
const PASTE_MARKS = /\x1b\[20[01]~/g;
/* eslint-enable no-control-regex */

/** `text` without any control character (for text typed at the prompt as one line). */
export function stripControls(text: string): string {
  return text.replace(CONTROLS, '');
}

/**
 * Pasted `text` without the bracketed paste marks (a pasted end mark would make the shell run
 * the rest as typed) and without control characters other than tab and line breaks.
 */
export function sanitizePaste(text: string): string {
  return text.replace(PASTE_MARKS, '').replace(CONTROLS_BUT_LINES, '');
}

/**
 * Pasted `text` (cleaned, see `sanitizePaste`) as the keys of one paste: its line breaks as
 * Enter (CR), as a terminal sends them, between the bracketed paste marks. The marks say where
 * the paste is all the way to the session: the command edited at the prompt takes it whole, and
 * `forProgram` drops them where the program did not ask for them.
 */
export function pasteKeys(text: string): string {
  return `\x1b[200~${text.replace(/\r?\n/g, '\r')}\x1b[201~`;
}

/**
 * `text` (a snippet, a command from the history or an answer) as keys to type into a terminal:
 * several lines as one paste (cleaned, see `pasteKeys`), so they stay one command; one line as
 * it is.
 */
export function textKeys(text: string): string {
  return isMultiLine(text) ? pasteKeys(sanitizePaste(text)) : text;
}

/**
 * Keys for the program in the terminal: the bracketed paste marks of a paste (`pasteKeys`) are
 * dropped unless it asked for them (`bracketed`, its bracketed paste mode), as a terminal does;
 * a line break in the paste then runs the line before it.
 */
export function forProgram(keys: string, bracketed: boolean): string {
  return bracketed ? keys : keys.replace(PASTE_MARKS, '');
}

/**
 * Text from outside the shell (a server's pre-login banner) for writing to the screen: no
 * control characters other than tab, line breaks as CR LF.
 */
export function plainTerminalText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(CONTROLS, (c) => (c === '\n' || c === '\t' ? c : ''))
    .replace(/\n/g, '\r\n');
}

/** Whether pasting `text` puts more than one line at the prompt (a final newline counts). */
export function isMultiLine(text: string): boolean {
  return /[\r\n]/.test(text);
}

/**
 * `text` with control characters made visible (`^C`, `^[`, `\t`, `\x9b`; a line break is
 * kept), at most `max` characters, for previews outside the terminal.
 */
export function visibleControls(text: string, max = 600): string {
  const shown = text.replace(/\r\n?/g, '\n').replace(CONTROLS, (c) => {
    const code = c.charCodeAt(0);
    if (c === '\n') return '\n';
    if (c === '\t') return '\\t';
    if (code < 0x20) return `^${String.fromCharCode(code + 0x40)}`;
    if (code === 0x7f) return '^?';
    return `\\x${code.toString(16)}`;
  });
  return shown.length > max ? `${shown.slice(0, max)}…` : shown;
}
