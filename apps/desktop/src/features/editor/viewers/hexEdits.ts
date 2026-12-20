// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Byte edits of binary documents in the hex view: bytes are overwritten in place (the file
 * keeps its size), with undo and redo. The edits live here, by document, until they are saved
 * or discarded; saving reads the file, applies them and writes it back. Also: reading a range
 * of the edited content and searching it.
 */
import { create } from 'zustand';

import i18n from '@/lib/i18n';
import { commands, type FsSource } from '@/lib/ipc';

import { registerBinaryEncoder } from '../documents';
import { updateDoc, useEditor, without } from '../store';

/** Largest file that can be edited (saving holds all of it in memory, twice). */
export const MAX_EDIT_BYTES = 48 * 1024 * 1024;
/** Bytes read from the file per request (the core's limit). */
export const READ_CHUNK = 1024 * 1024;
/** Undo steps kept. */
const MAX_UNDO = 5_000;

/** One change: the byte at `offset` became `value` (it was `prev`; `undefined`: unedited). */
export interface HexStep {
  offset: number;
  value: number;
  prev: number | undefined;
}

export interface HexSession {
  /** Edited bytes by offset. */
  bytes: ReadonlyMap<number, number>;
  steps: HexStep[];
  /** Steps applied (the rest can be redone). */
  at: number;
  /** The file version the edits were made against. */
  version: string | null;
}

export const useHexEdits = create<{ sessions: Record<string, HexSession> }>()(() => ({
  sessions: {},
}));

const encoders = new Map<string, () => void>();
let watching: (() => void) | null = null;

/** Applies `steps[from..to)` (forward) to `bytes`. */
function redoSteps(bytes: Map<number, number>, steps: HexStep[]): void {
  for (const s of steps) bytes.set(s.offset, s.value);
}

/** Undoes `steps` (last first) on `bytes`. */
function undoSteps(bytes: Map<number, number>, steps: HexStep[]): void {
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i];
    if (!s) continue;
    if (s.prev === undefined) bytes.delete(s.offset);
    else bytes.set(s.offset, s.prev);
  }
}

/** A session with `edits` (offset → byte) applied as one undo step each. */
export function withEdits(
  s: HexSession,
  edits: readonly (readonly [number, number])[],
): HexSession {
  const bytes = new Map(s.bytes);
  const added: HexStep[] = [];
  for (const [offset, value] of edits) {
    added.push({ offset, value, prev: bytes.get(offset) });
    bytes.set(offset, value & 0xff);
  }
  let steps = [...s.steps.slice(0, s.at), ...added];
  // Old steps that no longer fit are folded into the base (they can't be undone anymore).
  if (steps.length > MAX_UNDO) steps = steps.slice(steps.length - MAX_UNDO);
  return { ...s, bytes, steps, at: steps.length };
}

export function undone(s: HexSession): HexSession {
  const step = s.steps[s.at - 1];
  if (!step) return s;
  const bytes = new Map(s.bytes);
  undoSteps(bytes, [step]);
  return { ...s, bytes, at: s.at - 1 };
}

export function redone(s: HexSession): HexSession {
  const step = s.steps[s.at];
  if (!step) return s;
  const bytes = new Map(s.bytes);
  redoSteps(bytes, [step]);
  return { ...s, bytes, at: s.at + 1 };
}

/** `data` (read from `offset`) with the edits of `bytes` applied, as a copy. */
export function patched(
  data: Uint8Array,
  offset: number,
  bytes: ReadonlyMap<number, number>,
): Uint8Array {
  if (bytes.size === 0) return data;
  const out = data.slice();
  const end = offset + data.length;
  if (bytes.size < data.length) {
    for (const [o, v] of bytes) if (o >= offset && o < end) out[o - offset] = v;
  } else {
    for (let i = 0; i < out.length; i++) {
      const v = bytes.get(offset + i);
      if (v !== undefined) out[i] = v;
    }
  }
  return out;
}

export function decodeBase64(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/** Reads `length` bytes of a file from `offset` (any length; in pieces the core allows). */
export async function readBytes(
  source: FsSource,
  path: string,
  offset: number,
  length: number,
  signal?: { cancelled: boolean },
): Promise<Uint8Array> {
  const out = new Uint8Array(length);
  let got = 0;
  while (got < length) {
    if (signal?.cancelled) break;
    const piece = decodeBase64(
      await commands.fsReadRange(source, path, offset + got, Math.min(READ_CHUNK, length - got)),
    );
    if (piece.length === 0) break;
    out.set(piece, got);
    got += piece.length;
  }
  return got === length ? out : out.subarray(0, got);
}

/**
 * The bytes to look for: hex pairs (`de ad be ef`, `0xDEAD`, `de:ad`) when `hex`, otherwise
 * the text as UTF-8. `null` when the hex is not whole bytes.
 */
export function searchBytes(query: string, hex: boolean): Uint8Array | null {
  if (!hex) return query ? new TextEncoder().encode(query) : null;
  const digits = query.replace(/0x/gi, '').replace(/[\s:,_-]/g, '');
  if (digits === '' || digits.length % 2 !== 0 || !/^[\da-f]+$/i.test(digits)) return null;
  const out = new Uint8Array(digits.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(digits.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** The first index of `needle` in `hay` at or after `from`, or -1. */
export function indexOfBytes(hay: Uint8Array, needle: Uint8Array, from = 0): number {
  const first = needle[0];
  if (first === undefined) return -1;
  for (let i = Math.max(0, from); i + needle.length <= hay.length; i++) {
    i = hay.indexOf(first, i);
    if (i < 0 || i + needle.length > hay.length) return -1;
    let ok = true;
    for (let j = 1; j < needle.length; j++) {
      if (hay[i + j] !== needle[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return i;
  }
  return -1;
}

/**
 * The offset of the next match of `needle` at or after `from` in the edited file (wrapping
 * around to the start once), or `null`. Reads the file piece by piece; `signal` stops it.
 */
export async function findNext(
  source: FsSource,
  path: string,
  size: number,
  needle: Uint8Array,
  from: number,
  bytes: ReadonlyMap<number, number>,
  signal: { cancelled: boolean },
): Promise<number | null> {
  if (needle.length === 0 || needle.length > size) return null;
  const overlap = needle.length - 1;
  const scan = async (start: number, end: number): Promise<number | null> => {
    for (let at = start; at < end && !signal.cancelled; at += READ_CHUNK) {
      const len = Math.min(READ_CHUNK + overlap, size - at);
      const data = patched(await readBytes(source, path, at, len, signal), at, bytes);
      const i = indexOfBytes(data, needle);
      if (i >= 0 && at + i < end) return at + i;
    }
    return null;
  };
  return (await scan(from, size)) ?? (from > 0 ? await scan(0, from) : null);
}

/** The session of document `id`, if it has edits (or undone ones). */
export function hexSession(id: string): HexSession | undefined {
  return useHexEdits.getState().sessions[id];
}

function put(id: string, s: HexSession): void {
  useHexEdits.setState((st) => ({ sessions: { ...st.sessions, [id]: s } }));
  updateDoc(id, { dirty: s.at > 0 });
}

/** Overwrites bytes of document `id` (one undo step per byte). */
export function editBytes(id: string, edits: readonly (readonly [number, number])[]): void {
  const doc = useEditor.getState().docs[id];
  if (!doc?.ref || edits.length === 0) return;
  const s = hexSession(id) ?? { bytes: new Map(), steps: [], at: 0, version: doc.version };
  put(id, withEdits(s, edits));
  ensureEncoder(id);
}

export function undoHex(id: string): void {
  const s = hexSession(id);
  if (s && s.at > 0) put(id, undone(s));
}

export function redoHex(id: string): void {
  const s = hexSession(id);
  if (s && s.at < s.steps.length) put(id, redone(s));
}

/** Drops the edits of document `id`. */
export function discardHex(id: string): void {
  encoders.get(id)?.();
  encoders.delete(id);
  if (!(id in useHexEdits.getState().sessions)) return;
  useHexEdits.setState((st) => ({ sessions: without(st.sessions, id) }));
  if (id in useEditor.getState().docs) updateDoc(id, { dirty: false });
  if (Object.keys(useHexEdits.getState().sessions).length === 0) {
    watching?.();
    watching = null;
  }
}

function ensureEncoder(id: string): void {
  if (!encoders.has(id)) {
    encoders.set(
      id,
      registerBinaryEncoder(id, async () => {
        const doc = useEditor.getState().docs[id];
        const s = hexSession(id);
        if (!doc?.ref || !s || doc.size === null) throw new Error(i18n.t('viewer.hexNotReady'));
        const data = await readBytes(doc.ref.source, doc.ref.path, 0, doc.size);
        if (data.length !== doc.size) throw new Error(i18n.t('viewer.hexNotReady'));
        // The edits as of now are written; those made meanwhile stay (see `afterSave`).
        const written = hexSession(id) ?? s;
        return {
          bytes: patched(data, 0, written.bytes),
          saved: (version) => afterSave(id, data, written, version),
        };
      }),
    );
  }
  // Edits end with their document, and once it is saved (a new version) or reloaded.
  watching ??= useEditor.subscribe((st) => {
    for (const [sid, s] of Object.entries(useHexEdits.getState().sessions)) {
      const d = st.docs[sid];
      if (!d || (d.version !== s.version && !d.saving)) discardHex(sid);
    }
  });
}

/**
 * The edits of `now` still to save once the file is `base` with the edits of `written` (those
 * made, undone or redone since): offset → byte, in offset order.
 */
export function editsSince(
  base: Uint8Array,
  written: ReadonlyMap<number, number>,
  now: ReadonlyMap<number, number>,
): [number, number][] {
  const out: [number, number][] = [];
  for (const offset of new Set([...written.keys(), ...now.keys()])) {
    const want = now.get(offset) ?? base[offset];
    const has = written.get(offset) ?? base[offset];
    if (want !== undefined && want !== has) out.push([offset, want]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

/**
 * Document `id`'s file is now `base` with the edits of `written`, at `version`. Edits made
 * while it was written start a session of their own against that version (the undo history
 * before the save ends). Returns whether there are such edits.
 */
function afterSave(id: string, base: Uint8Array, written: HexSession, version: string): boolean {
  const now = hexSession(id);
  if (!now || now === written) return false;
  const left = editsSince(base, written.bytes, now.bytes);
  if (left.length === 0) return false;
  const empty: HexSession = { bytes: new Map(), steps: [], at: 0, version };
  useHexEdits.setState((st) => ({ sessions: { ...st.sessions, [id]: withEdits(empty, left) } }));
  return true;
}

/** A value of the data inspector: its label and the bytes at the cursor read as it. */
export interface Inspected {
  label: string;
  value: string;
}

/**
 * The bytes at the cursor (`bytes[0]` is the cursor's; `null`: not read yet or past the end)
 * as integers, floats and text, in little- or big-endian order.
 */
export function inspectBytes(
  bytes: readonly (number | null)[],
  littleEndian: boolean,
): Inspected[] {
  const have = (n: number) => bytes.length >= n && bytes.slice(0, n).every((b) => b !== null);
  const view = (n: number): DataView | null => {
    if (!have(n)) return null;
    return new DataView(Uint8Array.from(bytes.slice(0, n) as number[]).buffer);
  };
  const out: Inspected[] = [];
  const add = (label: string, n: number, read: (v: DataView) => string) => {
    const v = view(n);
    out.push({ label, value: v ? read(v) : '—' });
  };
  add('binary', 1, (v) => v.getUint8(0).toString(2).padStart(8, '0'));
  add('int8', 1, (v) => String(v.getInt8(0)));
  add('uint8', 1, (v) => String(v.getUint8(0)));
  add('int16', 2, (v) => String(v.getInt16(0, littleEndian)));
  add('uint16', 2, (v) => String(v.getUint16(0, littleEndian)));
  add('int32', 4, (v) => String(v.getInt32(0, littleEndian)));
  add('uint32', 4, (v) => String(v.getUint32(0, littleEndian)));
  add('int64', 8, (v) => String(v.getBigInt64(0, littleEndian)));
  add('uint64', 8, (v) => String(v.getBigUint64(0, littleEndian)));
  add('float32', 4, (v) => String(v.getFloat32(0, littleEndian)));
  add('float64', 8, (v) => String(v.getFloat64(0, littleEndian)));
  add('utf-8', 1, () => utf8At(bytes));
  return out;
}

/** The UTF-8 character starting at `bytes[0]`, or `·` when it does not start one. */
function utf8At(bytes: readonly (number | null)[]): string {
  const b = bytes[0];
  if (b === null || b === undefined) return '—';
  const len =
    b < 0x80 ? 1 : b >> 5 === 0b110 ? 2 : b >> 4 === 0b1110 ? 3 : b >> 3 === 0b11110 ? 4 : 0;
  if (len === 0 || bytes.length < len) return '·';
  const seq = bytes.slice(0, len);
  if (seq.some((x) => x === null)) return '—';
  try {
    const ch = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(seq as number[]));
    const code = ch.codePointAt(0) ?? 0;
    const shown = code < 0x20 || code === 0x7f ? '' : `${ch} `;
    return `${shown}U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
  } catch {
    return '·';
  }
}
