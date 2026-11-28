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
