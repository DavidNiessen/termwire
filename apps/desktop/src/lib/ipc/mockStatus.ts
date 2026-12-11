// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The core's program status board (`term_intel::status`) for the browser mock: the mock shells'
 * output is read for `OSC 7501` reports, `OSC 9;4` progress and the prompt's start (`OSC 133;A`)
 * as the core reads a session's output, and the records go to the terminal as `programStatus`
 * events. Never part of the Tauri runtime path; the core's rules are tested in Rust.
 */
import type { BlockedKind, ProgramState, ProgramStatusRecord, SessionEvent } from './index';

interface Board {
  records: Map<string, ProgramStatusRecord & { own: string | null }>;
  version: number;
  reported: boolean;
}

/** A session's events channel. */
interface MockChannel {
  onmessage: (msg: SessionEvent) => void;
}

/** By the session's channel (it goes with the session). */
const boards = new WeakMap<MockChannel, Board>();

function board(channel: MockChannel): Board {
  let b = boards.get(channel);
  if (!b) {
    b = { records: new Map(), version: 0, reported: false };
    boards.set(channel, b);
  }
  return b;
}

const STATES: readonly string[] = ['idle', 'working', 'blocked', 'done', 'error'];
const KINDS: readonly string[] = ['permission', 'question', 'auth'];
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f-\x9f]/;

/** Decodes a base64 text; `undefined`: skip the pair, `null`: discard the report. */
function text(v: string, max: number): string | null | undefined {
  let bin: string;
  try {
    bin = atob(v);
  } catch {
    return undefined;
  }
  if (bin.length > max) return null;
  try {
    const s = new TextDecoder('utf-8', { fatal: true }).decode(
      Uint8Array.from(bin, (c) => c.charCodeAt(0)),
    );
    return CONTROL.test(s) ? null : s.replace(/[\u202a-\u202e\u2066-\u2069\u200e\u200f]/g, '');
  } catch {
    return null;
  }
}

function validId(v: string): boolean {
  const segs = v.split('/');
  return (
    v.length <= 128 &&
    segs.length <= 8 &&
    segs.every((s) => s.length > 0 && s.length <= 32 && /^[\x21-\x7e]+$/.test(s))
  );
}

/** Applies one `OSC 7501` body; whether the records changed. */
function report(b: Board, body: string, now: number): boolean {
  if (body.startsWith('?') || body.length > 4087) return false;
  const f: Record<string, string> = {};
  let title: string | null = null;
  let msg: string | null = null;
  for (const pair of body.split(':')) {
    const eq = pair.indexOf('=');
    if (eq <= 0 || eq === pair.length - 1) continue;
    const key = pair.slice(0, eq);
    const value = pair.slice(eq + 1);
    if (key === 'title' || key === 'msg') {
      const t = text(value, key === 'title' ? 192 : 2048);
      if (t === null) return false;
      if (t !== undefined) {
        if (key === 'title') title = t;
        else msg = t;
      }
    } else if (key === 'kind' && !KINDS.includes(value)) continue;
    else if (key === 'progress' && !(/^\d{1,3}$/.test(value) && Number(value) <= 100)) continue;
    else if (key === 'app' && !/^[A-Za-z0-9._-]{1,64}$/.test(value)) continue;
    else f[key] = value;
  }
  const id = f.id ?? '';
  if (f.id !== undefined && !validId(f.id)) return false;
  const state = f.state;
  if (state !== 'clear' && (state === undefined || !STATES.includes(state))) return false;
  const first = !b.reported;
  b.reported = true;
  if (first) b.records.delete('');
  if (state === 'clear') {
    for (const k of [...b.records.keys()]) {
      if (!f.id || k === id || k.startsWith(`${id}/`)) b.records.delete(k);
    }
    return true;
  }
  const st = state as ProgramState;
  b.records.set(id, {
    id,
    state: st,
    kind: st === 'blocked' && f.kind ? (f.kind as BlockedKind) : null,
    progress: (st === 'working' || st === 'blocked') && f.progress ? Number(f.progress) : null,
    app: f.app ?? null,
    own: f.app ?? null,
    title: title === '' ? null : title,
    msg: msg === '' ? null : msg,
    updatedAt: now,
  });
  return true;
}

function progress(b: Board, params: string, now: number): boolean {
  if (b.reported) return false;
  const [st, pct] = params.split(';');
  const p = pct !== undefined && /^\d+$/.test(pct) ? Math.min(100, Number(pct)) : null;
  if (st === '0') return b.records.delete('');
  const rec = (
    state: ProgramState,
    progressValue: number | null,
  ): ProgramStatusRecord & {
    own: string | null;
  } => ({
    id: '',
    state,
    kind: null,
    progress: progressValue,
    app: null,
    own: null,
    title: null,
    msg: null,
    updatedAt: now,
  });
  if (st === '1' || st === '4') b.records.set('', rec('working', p ?? 0));
  else if (st === '2') b.records.set('', rec('error', null));
  else if (st === '3') b.records.set('', rec('working', null));
  else return false;
  return true;
}

function dropWhere(b: Board, drop: (s: ProgramState) => boolean): boolean {
  let changed = false;
  for (const [k, r] of b.records) {
    if (drop(r.state)) {
      b.records.delete(k);
      changed = true;
    }
  }
  return changed;
}

const live = (s: ProgramState) => s === 'idle' || s === 'working' || s === 'blocked';

function snapshot(b: Board): { version: number; records: ProgramStatusRecord[] } {
  const records = [...b.records.values()]
    .sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
    .map(({ own, ...r }) => {
      // Children take the closest ancestor's app (the root's last).
      let app = own;
      for (let id = r.id; !app && id;) {
        id = id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : '';
        app = b.records.get(id)?.own ?? null;
      }
      return { ...r, app };
    });
  return { version: b.version, records };
}

/** Reads what a session wrote, as the core does; tells its `channel` when the records changed. */
export function mockStatusOutput(channel: MockChannel, text: string): void {
  if (!text.includes('\x1b]')) return;
  const b = board(channel);
  const now = Date.now();
  let changed = false;
  // eslint-disable-next-line no-control-regex
  for (const m of text.matchAll(/\x1b\]([^\x07\x1b]*)(?:\x07|\x1b\\)/g)) {
    const payload = m[1] ?? '';
    if (payload.startsWith('7501;')) changed = report(b, payload.slice(5), now) || changed;
    else if (payload.startsWith('9;4;')) changed = progress(b, payload.slice(4), now) || changed;
    else if (payload === '133;A' || payload === '633;A') changed = dropWhere(b, live) || changed;
  }
  if (changed) {
    b.version += 1;
    channel.onmessage({ type: 'programStatus', ...snapshot(b) });
  }
}

/** `session_status_seen`: the session's `done` and `error` records go. */
export function mockStatusSeen(channel: MockChannel): {
  version: number;
  records: ProgramStatusRecord[];
} {
  const b = board(channel);
  if (dropWhere(b, (s) => !live(s))) b.version += 1;
  return snapshot(b);
}
