// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The keys the integration scripts bind, and what the app sends with them, the same for every
 * shell: a key that says what to do (take the shell's line, empty it, run it, stop a job, report
 * what a job wrote), then the data it needs, if any, as data keys (one for each half byte, the
 * high half first).
 *
 * Data never goes as characters that a key handler reads from the terminal itself: that would
 * race the shell's line editor, which reads ahead (PSReadLine queues every key that came, in a
 * thread of its own; readline gathers typeahead; fish matches key sequences with what it read
 * past them), and what the editor took first would be typed into the line instead. A key the
 * scripts bind is handed to its handler by the editor itself, in the order the keys came, from
 * its own queue; a data key that comes without a key before it does nothing, and none is ever
 * typed into the line.
 *
 * Each script reports the keys it binds at each prompt: `OSC 633;P;Keys=<nonce>;<set>`, with the
 * session's nonce, so a program cannot make the app send keys a shell does not bind.
 * - `csi` (bash, zsh, fish 3): keys no keyboard sends, `ESC [2428~` to `ESC [2455~`.
 * - `f` (fish 4) and `ps` (PowerShell) read keys themselves and know only keys a keyboard has
 *   (Windows' console passes on only the function keys it knows, F1 to F12): Ctrl+Alt+Shift+F7
 *   to F12, and as data keys Ctrl+Alt+F5 to F12 (0 to 7) and Alt+Shift+F5 to F12 (8 to 15).
 *   PSReadLine has no bracketed paste and may have keys of its own for quotes and brackets: a
 *   command goes to it as data keys too (its UTF-8 bytes), after the key that empties the line.
 */
import { NEWLINE_KEY } from './keys';

export type KeySetName = 'csi' | 'f' | 'ps';

export interface IntegrationKeys {
  name: KeySetName;
  /** Reports the shell's line (`OSC 633;P;Line=`) and empties it. */
  take: string;
  /** Empties the shell's line; with `put`, the command to put into it follows as data keys. */
  clear: string;
  /** Runs the shell's line (with `put`: the command put into it). */
  accept: string;
  /** Stops a background job: its id (8 data keys) and the signal (one) follow. */
  stop: string;
  /**
   * Has the shell draw its prompt again where the cursor is (under what a process in the
   * background printed), where the editor reported it binds it (`Editor=<nonce>;redraw`).
   */
  redraw: string;
  /** Reports what a job wrote (PowerShell keeps it): its id follows. `null`: none. */
  output: string | null;
  /** The key for each half byte, 0 to 15. */
  data: readonly string[];
  /** The command goes as data keys (the shell's editor has no bracketed paste). */
  put: boolean;
}

/** `CSI n ; m ~` with the codes of F8 to F12 and of F5 to F12. */
const fn = (code: number, mod: number) => `\x1b[${String(code)};${String(mod)}~`;
const F5_TO_F12 = [15, 17, 18, 19, 20, 21, 23, 24];
const CTRL_ALT = 7;
const ALT_SHIFT = 4;
const CTRL_ALT_SHIFT = 8;

const FN_KEYS = {
  take: fn(20, CTRL_ALT_SHIFT),
  clear: fn(21, CTRL_ALT_SHIFT),
  redraw: fn(18, CTRL_ALT_SHIFT),
  accept: fn(24, CTRL_ALT_SHIFT),
  stop: fn(23, CTRL_ALT_SHIFT),
  data: [...F5_TO_F12.map((c) => fn(c, CTRL_ALT)), ...F5_TO_F12.map((c) => fn(c, ALT_SHIFT))],
};

export const KEY_SETS: Readonly<Record<KeySetName, IntegrationKeys>> = {
  csi: {
    name: 'csi',
    take: '\x1b[2429~',
    clear: '\x1b[2430~',
    redraw: '\x1b[2431~',
    accept: '\x1b[2432~',
    stop: '\x1b[2428~',
    output: null,
    data: Array.from({ length: 16 }, (_, n) => `\x1b[${String(2440 + n)}~`),
    put: false,
  },
  f: { name: 'f', ...FN_KEYS, output: null, put: false },
  ps: { name: 'ps', ...FN_KEYS, output: fn(19, CTRL_ALT_SHIFT), put: true },
};

/** The keys of a `Keys=` report (`<nonce>;<set>`); `null` unless it is the script's. */
export function parseKeys(value: string, nonce: string | null): IntegrationKeys | null {
  const [from, name, ...rest] = value.split(';');
  if (!nonce || from !== nonce || rest.length > 0) return null;
  return name === 'csi' || name === 'f' || name === 'ps' ? KEY_SETS[name] : null;
}

/** The data keys for half bytes `nibbles` (each 0 to 15). */
export function nibbleKeys(keys: IntegrationKeys, nibbles: readonly number[]): string {
  return nibbles.map((n) => keys.data[n & 15] ?? '').join('');
}

/** The data keys for `bytes`, the high half of each first. */
export function byteKeys(keys: IntegrationKeys, bytes: Uint8Array): string {
  const nibbles: number[] = [];
  for (const b of bytes) nibbles.push(b >> 4, b & 15);
  return nibbleKeys(keys, nibbles);
}

/** The data keys for `text`, as UTF-8. */
export function textKeys(keys: IntegrationKeys, text: string): string {
  return byteKeys(keys, new TextEncoder().encode(text));
}

/**
 * The data keys for a job or process id (digits, as the shell reported it): 8 half bytes, the
 * most significant first. `null` for one that does not fit in 31 bits (no shell has such ids).
 */
export function idKeys(keys: IntegrationKeys, id: string): string | null {
  if (!/^\d{1,10}$/.test(id)) return null;
  const n = Number(id);
  if (n > 0x7fffffff) return null;
  return nibbleKeys(
    keys,
    Array.from({ length: 8 }, (_, i) => (n >>> (28 - 4 * i)) & 15),
  );
}

/** The signals a job is stopped with, as the data key after its id says. */
const SIGNALS = { INT: 0, TERM: 1, KILL: 2 } as const;

/** What stops job `id` with `signal`; `null` for an id no shell has. */
export function stopKeys(
  keys: IntegrationKeys,
  id: string,
  signal: keyof typeof SIGNALS,
): string | null {
  const data = idKeys(keys, id);
  return data === null ? null : `${keys.stop}${data}${nibbleKeys(keys, [SIGNALS[signal]])}`;
}

/** What asks for what job `id` wrote; `null` where the shell has no such key. */
export function outputKeys(keys: IntegrationKeys, id: string): string | null {
  const data = idKeys(keys, id);
  return keys.output === null || data === null ? null : `${keys.output}${data}`;
}

/**
 * Data keys of a command go in parts of this many, each sent once the shell acknowledged the one
 * before (`OSC 633;P;Got=<nonce>;<keys so far>`): .NET on Linux and macOS reads 1024 bytes of
 * keys at a time, and a key cut off there would be taken for keys of its own (typed into the
 * line). A part is under 1024 bytes with the key before or after it.
 */
export const PUT_PART = 128;

/**
 * What runs `text` (the shell's line emptied first), in the parts to send: one, pasted
 * (`bracketed`: the terminal's bracketed paste mode is on) or typed, its line breaks as the key
 * the scripts bind to a new line in the command; or, where the shell's editor has no bracketed
 * paste (`put`), as data keys (its length in bytes as 8 half bytes, then its UTF-8 bytes) in
 * parts of [`PUT_PART`]. The shell runs the command only if all of it came.
 */
export function commandParts(keys: IntegrationKeys, text: string, bracketed: boolean): string[] {
  if (keys.put) {
    const bytes = new TextEncoder().encode(text);
    const nibbles = Array.from({ length: 8 }, (_, i) => (bytes.length >>> (28 - 4 * i)) & 15);
    for (const b of bytes) nibbles.push(b >> 4, b & 15);
    const parts: string[] = [];
    for (let at = 0; at < nibbles.length; at += PUT_PART) {
      parts.push(nibbleKeys(keys, nibbles.slice(at, at + PUT_PART)));
    }
    parts[0] = `${keys.clear}${parts[0] ?? ''}`;
    // The last part ends with the key that runs it, or is that key alone (a whole last part was
    // acknowledged first, as the others).
    if (nibbles.length % PUT_PART) parts[parts.length - 1] = `${parts.at(-1) ?? ''}${keys.accept}`;
    else parts.push(keys.accept);
    return parts;
  }
  const body = bracketed ? `\x1b[200~${text}\x1b[201~` : text.replace(/\n/g, NEWLINE_KEY);
  return [`${keys.clear}${body}${keys.accept}`];
}
