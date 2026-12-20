// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Image edit sessions, by document: the undo history of pixels. A session outlives its view
 * (switching to another file and back keeps the edits) and ends when the edits are discarded
 * or the document closes. While one is open, saving the document writes its pixels.
 */
import { create } from 'zustand';

import i18n from '@/lib/i18n';

import { registerBinaryEncoder } from '../documents';
import { updateDoc, useEditor, without } from '../store';
import { encode, FormatError, writableType, type Canvas } from './imageOps';

/** Undo steps kept. */
const MAX_HISTORY = 12;
/** Pixels kept over all undo steps (about 800 MB of canvases); older steps go first. */
const MAX_PIXELS = 200_000_000;

export interface ImageSession {
  steps: Canvas[];
  at: number;
  /** The step that matches the file (`-1`: none does). */
  saved: number;
  /** The file version the session started from. */
  version: string | null;
}

interface State {
  sessions: Record<string, ImageSession>;
}

export const useImageSessions = create<State>()(() => ({ sessions: {} }));

const encoders = new Map<string, () => void>();
let watching: (() => void) | null = null;

function set(id: string, s: ImageSession): void {
  useImageSessions.setState((st) => ({ sessions: { ...st.sessions, [id]: s } }));
  updateDoc(id, { dirty: s.at !== s.saved });
}

/** The current pixels of document `id`'s session. */
export function current(id: string): Canvas | null {
  const s = useImageSessions.getState().sessions[id];
  return s ? (s.steps[s.at] ?? null) : null;
}

/** Starts (or restarts, after a save) editing document `id` with `canvas`. */
export function startSession(id: string, canvas: Canvas, version: string | null): void {
  set(id, { steps: [canvas], at: 0, saved: 0, version });
  if (!encoders.has(id)) {
    encoders.set(
      id,
      registerBinaryEncoder(id, async (path) => {
        const c = current(id);
        const type = writableType(path);
        if (!c) throw new Error(i18n.t('imageEdit.notReady'));
        if (!type) throw new Error(i18n.t('imageEdit.formatUnsupported'));
        try {
          return { bytes: await encode(c, type), saved: (version) => afterSave(id, c, version) };
        } catch (e) {
          if (e instanceof FormatError) throw new Error(i18n.t('imageEdit.formatUnsupported'));
          throw e;
        }
      }),
    );
  }
  // Sessions of documents that close end with them.
  watching ??= useEditor.subscribe((st, prev) => {
    if (st.docs === prev.docs) return;
    for (const sid of Object.keys(useImageSessions.getState().sessions))
      if (!(sid in st.docs)) endSession(sid);
  });
}

/**
 * Document `id`'s file now holds `written` (one of its steps), at `version`. Without edits since,
 * the session starts again from the file (as it was written); with some, it goes on against
 * that version, `written` being the saved step. Returns whether there are such edits.
 */
export function afterSave(id: string, written: Canvas, version: string): boolean {
  const s = useImageSessions.getState().sessions[id];
  if (!s || s.steps[s.at] === written) return false;
  set(id, { ...s, saved: s.steps.indexOf(written), version });
  return true;
}

/** Applies `op` to the pixels as a new undo step. */
export function applyOp(id: string, op: (c: Canvas) => Canvas): void {
  const s = useImageSessions.getState().sessions[id];
  const cur = s?.steps[s.at];
  if (!s || !cur) return;
  const steps = [...s.steps.slice(0, s.at + 1), op(cur)];
  let drop = Math.max(0, steps.length - MAX_HISTORY);
  const pixels = (c: Canvas) => c.width * c.height;
  let total = steps.slice(drop).reduce((sum, c) => sum + pixels(c), 0);
  while (total > MAX_PIXELS && drop < steps.length - 1) {
    const old = steps[drop];
    if (old) total -= pixels(old);
    drop++;
  }
  const saved = s.saved - drop;
  set(id, {
    ...s,
    steps: steps.slice(drop),
    at: steps.length - 1 - drop,
    saved: saved < 0 ? -1 : saved,
  });
}

export function undo(id: string): void {
  const s = useImageSessions.getState().sessions[id];
  if (s && s.at > 0) set(id, { ...s, at: s.at - 1 });
}

export function redo(id: string): void {
  const s = useImageSessions.getState().sessions[id];
  if (s && s.at < s.steps.length - 1) set(id, { ...s, at: s.at + 1 });
}

/** Ends the session of document `id`, dropping unsaved edits. */
export function endSession(id: string): void {
  encoders.get(id)?.();
  encoders.delete(id);
  if (!(id in useImageSessions.getState().sessions)) return;
  useImageSessions.setState((st) => ({ sessions: without(st.sessions, id) }));
  if (id in useEditor.getState().docs) updateDoc(id, { dirty: false });
  if (Object.keys(useImageSessions.getState().sessions).length === 0) {
    watching?.();
    watching = null;
  }
}
