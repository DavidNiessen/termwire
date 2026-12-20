// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Input to a session, however long: the core takes at most `MAX_WRITE` bytes of UTF-8 a write
 * (`session_write`), so a longer paste goes in parts, cut between characters, one after the
 * other. Writes after it wait for it, so that everything reaches the program in the order it
 * was sent.
 */

/** The most UTF-8 bytes the core takes in one write (`MAX_INPUT` in `commands/sessions.rs`). */
export const MAX_WRITE = 1024 * 1024;

/** UTF-8 bytes of UTF-16 unit `c` alone (a lone surrogate is written as U+FFFD, three). */
function utf8Bytes(c: number): number {
  if (c < 0x80) return 1;
  return c < 0x800 ? 2 : 3;
}

/** Whether units `i` and `i + 1` of `s` are a surrogate pair (one character, four bytes). */
function isPair(s: string, i: number): boolean {
  const hi = s.charCodeAt(i);
  if (hi < 0xd800 || hi > 0xdbff || i + 1 >= s.length) return false;
  const lo = s.charCodeAt(i + 1);
  return lo >= 0xdc00 && lo <= 0xdfff;
}

/**
 * Splits `data` into parts of at most `max` bytes of UTF-8 each, never inside a character (a
 * surrogate pair stays whole). `[]` for nothing; one part when it fits.
 */
export function chunkUtf8(data: string, max = MAX_WRITE): string[] {
  if (data.length === 0) return [];
  // Three bytes a unit at most (four only for a pair, two units): short enough as it is.
  if (data.length * 3 <= max) return [data];
  const parts: string[] = [];
  let start = 0;
  let bytes = 0;
  let i = 0;
  while (i < data.length) {
    const pair = isPair(data, i);
    const units = pair ? 2 : 1;
    const n = pair ? 4 : utf8Bytes(data.charCodeAt(i));
    if (bytes + n > max && i > start) {
      parts.push(data.slice(start, i));
      start = i;
      bytes = 0;
    }
    bytes += n;
    i += units;
  }
  parts.push(data.slice(start));
  return parts;
}

/**
 * Sends input with `write` (one call per part, see `chunkUtf8`), in order: a long input goes
 * part after part, each once the one before is taken, and anything sent meanwhile waits behind
 * it. Input that fits, with nothing waiting, is sent at once. A write that fails is dropped (the
 * session ended), and with it the rest of its input.
 */
export function inputWriter(
  write: (id: string, data: string) => Promise<unknown>,
  max = MAX_WRITE,
): (id: string, data: string) => void {
  /** The last write still waiting to be taken, or `null` when none is. */
  let tail: Promise<void> | null = null;
  return (id, data) => {
    const parts = chunkUtf8(data, max);
    if (parts.length === 0) return;
    if (parts.length === 1 && !tail) {
      void write(id, data).catch(() => undefined);
      return;
    }
    // A part not taken ends the input: the rest never reaches the program without it.
    let failed = false;
    let next: Promise<void> = tail ?? Promise.resolve();
    for (const part of parts) {
      next = next.then(async () => {
        if (failed) return;
        await write(id, part).catch(() => {
          failed = true;
        });
      });
    }
    const mine = next;
    tail = mine;
    void mine.then(() => {
      if (tail === mine) tail = null;
    });
  };
}
