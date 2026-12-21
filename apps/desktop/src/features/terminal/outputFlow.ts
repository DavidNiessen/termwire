// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Output of a session as it arrives on its channel, and the flow control that goes with it
 * (see `sessions::ipc` and `sessions::flow` in the core).
 *
 * Output comes raw, on the same channel as the session's JSON events: a message whose first
 * byte is {@link TERMINAL} carries the terminal's output, one whose first byte is {@link JOB}
 * a background block's (then the length of its id, one byte, and the id). The terminal tells
 * the core how much of it xterm has parsed: the core stops reading while too much waits.
 */

/** Tag of a raw message with the terminal's output. */
export const TERMINAL = 0;
/** Tag of a raw message with a background block's output. */
export const JOB = 1;

/** A raw output message, parsed. */
export type OutputFrame =
  { kind: 'terminal'; data: Uint8Array } | { kind: 'job'; id: string; data: Uint8Array };

/** The bytes of a channel message that is raw (an `ArrayBuffer`), else `null` (an event). */
export function rawBytes(message: unknown): Uint8Array | null {
  if (message instanceof ArrayBuffer) return new Uint8Array(message);
  if (ArrayBuffer.isView(message)) {
    return new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
  }
  return null;
}

const ids = new TextDecoder();

/** The output in a raw message, `null` for one this build does not know. */
export function parseFrame(bytes: Uint8Array): OutputFrame | null {
  if (bytes.length === 0) return null;
  if (bytes[0] === TERMINAL) return { kind: 'terminal', data: bytes.subarray(1) };
  if (bytes[0] === JOB && bytes.length >= 2) {
    const end = 2 + (bytes[1] ?? 0);
    if (end > bytes.length) return null;
    return { kind: 'job', id: ids.decode(bytes.subarray(2, end)), data: bytes.subarray(end) };
  }
  return null;
}

/** Encodes a raw message (the mock IPC sends these). */
export function encodeFrame(data: Uint8Array, job?: string): ArrayBuffer {
  const id = job === undefined ? null : new TextEncoder().encode(job).subarray(0, 255);
  const head = id ? 2 + id.length : 1;
  const out = new Uint8Array(head + data.length);
  if (id) {
    out[0] = JOB;
    out[1] = id.length;
    out.set(id, 2);
  } else out[0] = TERMINAL;
  out.set(data, head);
  return out.buffer;
}

/** Acknowledged at once once this much was parsed. */
export const ACK_BATCH = 128 * 1024;
/** Less than {@link ACK_BATCH} parsed is acknowledged this long after (milliseconds). */
export const ACK_DELAY = 20;

/**
 * Tells the core how much output of a session was parsed, in batches (see {@link ACK_BATCH}).
 * What is parsed before the session's id is known waits for it.
 */
export class OutputAcks {
  private pending = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private id: string | null = null;
  private disposed = false;

  constructor(private readonly send: (id: string, bytes: number) => void) {}

  /** The session's id, once known. */
  attach(id: string): void {
    this.id = id;
    this.flush();
  }

  /** `bytes` more were parsed. */
  parsed(bytes: number): void {
    if (this.disposed || bytes <= 0) return;
    this.pending += bytes;
    if (this.pending >= ACK_BATCH) this.flush();
    else this.timer ??= setTimeout(() => this.flush(), ACK_DELAY);
  }

  flush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.disposed || this.id === null || this.pending === 0) return;
    const bytes = this.pending;
    this.pending = 0;
    this.send(this.id, bytes);
  }

  /** The session is gone: nothing more is told. */
  dispose(): void {
    this.disposed = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
