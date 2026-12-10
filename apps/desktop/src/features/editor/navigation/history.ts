// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Where jumps started, for Back and Forward as in IntelliJ (⌘[ and ⌘], Ctrl+Alt+← and →): every
 * jump to a declaration, an implementation or a usage remembers the spot it left, across files
 * and into library sources. Back goes to the last of them; Forward returns.
 */
import type { editor } from 'monaco-editor';

import type { FileRef } from '@/stores/app';

import { docOfUri, revealAt } from '../documents';
import { openDoc, openInEditor } from '../open';
import { useEditor } from '../store';

/** A spot in a document: a file's (by `ref`), or one without a file (a library source). */
export interface Spot {
  docId: string;
  ref: FileRef | null;
  line: number;
  column: number;
}

/** Most spots kept each way. */
const MAX = 100;

const back: Spot[] = [];
const forward: Spot[] = [];

/** Where the cursor of `ed` is, as a spot to come back to. */
export function spotOf(ed: editor.ICodeEditor): Spot | null {
  const model = ed.getModel();
  const pos = ed.getPosition();
  const docId = model ? docOfUri(model.uri) : null;
  if (!docId || !pos) return null;
  const ref = useEditor.getState().docs[docId]?.ref ?? null;
  return { docId, ref, line: pos.lineNumber, column: pos.column };
}

const same = (a: Spot, b: Spot) => a.docId === b.docId && a.line === b.line;

/** Remembers `from`, where a jump starts (Forward is forgotten, as after any new jump). */
export function recordJump(from: Spot | null): void {
  if (!from) return;
  const last = back.at(-1);
  if (!last || !same(last, from)) back.push(from);
  if (back.length > MAX) back.splice(0, back.length - MAX);
  forward.length = 0;
}

/** Shows `spot`; `false` when its document is gone (a library source that was closed). */
function show(spot: Spot): boolean {
  if (spot.ref) {
    openInEditor({ ...spot.ref, line: spot.line, column: spot.column });
    return true;
  }
  if (!useEditor.getState().docs[spot.docId]) return false;
  openDoc(spot.docId, null);
  revealAt(spot.docId, spot.line, spot.column);
  return true;
}

function step(ed: editor.ICodeEditor, from: Spot[], to: Spot[]): void {
  const here = spotOf(ed);
  for (let spot = from.pop(); spot; spot = from.pop()) {
    if (here && same(spot, here)) continue;
    if (!show(spot)) continue;
    if (here) to.push(here);
    return;
  }
}

/** Goes back to where the last jump started. */
export function navigateBack(ed: editor.ICodeEditor): void {
  step(ed, back, forward);
}

/** Goes forward again to where Back came from. */
export function navigateForward(ed: editor.ICodeEditor): void {
  step(ed, forward, back);
}

/** Whether Back and Forward have somewhere to go (menus). */
export function historyState(): { back: boolean; forward: boolean } {
  return { back: back.length > 0, forward: forward.length > 0 };
}

/** Forgets every spot (tests, vault lock). */
export function clearHistory(): void {
  back.length = 0;
  forward.length = 0;
}
