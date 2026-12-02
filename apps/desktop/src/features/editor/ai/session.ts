// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The local AI in the code editor, one session per editor group:
 *
 * - **Ask AI** (Mod+I): a prompt at the selection (or the cursor); Enter sends the instruction,
 *   the selection and a bounded part of the code around it to the on-device model.
 * - The answer is a **proposal**: the lines it would remove are marked, the new code shows
 *   under them, and nothing changes until **Accept** applies it as one undoable edit.
 *   **Discard** (or Esc) drops it.
 * - **Explain** shows what the selected code does, under it.
 * - **Fix with AI** (a quick fix of a diagnostic, or in the Problems panel) asks for a fix of
 *   the diagnostic's lines with its message as the instruction.
 *
 * Esc while the model works cancels the request. The session ends when the editor shows
 * another document.
 */
import type { IDisposable, IRange, editor as MonacoEditor } from 'monaco-editor';
import { toast } from 'sonner';
import { create } from 'zustand';

import { commands, errorMessage, isCmdError } from '@/lib/ipc';
import i18n from '@/lib/i18n';

import { editorOfGroup } from '../CodeEditor';
import { docOfUri, modelOf } from '../documents';
import { monacoIfLoaded } from '../monaco/loader';
import { activeGroup, useEditor } from '../store';
import { ensureAiReady } from './availability';
import {
  CONTEXT_AFTER_CHARS,
  CONTEXT_BEFORE_CHARS,
  MAX_SELECTION_CHARS,
  fitReplacement,
  fixInstruction,
  headChars,
  lineDiff,
  splitLines,
  tailChars,
  wholeLines,
  type FixTarget,
} from './codeAi';

export type AiPhase =
  /** Typing the instruction (with the last error, if any). */
  | { kind: 'prompt'; error: string | null }
  /** The model is working. */
  | { kind: 'busy' }
  /** A proposal to accept or discard. */
  | { kind: 'review'; code: string; explanation: string; added: number[] }
  /** An explanation (or why there is none). */
  | { kind: 'explain'; text: string; error: string | null };

export interface AiSession {
  /** Changes with every session (React keys, stale answers). */
  id: number;
  mode: 'edit' | 'explain' | 'fix';
  instruction: string;
  phase: AiPhase;
  /** The panel shows under this line (0: above the first line). */
  afterLine: number;
}

export const useEditorAi = create<{ sessions: Record<string, AiSession> }>()(() => ({
  sessions: {},
}));

/** What a session holds besides its state: the editor, the tracked range, the request. */
interface Live {
  id: number;
  ed: MonacoEditor.IStandaloneCodeEditor;
  model: MonacoEditor.ITextModel;
  /** Follows the target range through edits elsewhere in the file. */
  range: MonacoEditor.IEditorDecorationsCollection;
  /** Highlights: the target while asking, the removed lines while reviewing. */
  marks: MonacoEditor.IEditorDecorationsCollection;
  /** The target's text when the request was sent (an accept checks it is unchanged). */
  original: string;
  requestId: string | null;
  subs: IDisposable[];
}

const live = new Map<string, Live>();
let nextSession = 0;

function newRequestId(): string {
  return typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function setSession(groupId: string, session: AiSession | null): void {
  useEditorAi.setState((s) => ({
    sessions: session
      ? { ...s.sessions, [groupId]: session }
      : Object.fromEntries(Object.entries(s.sessions).filter(([g]) => g !== groupId)),
  }));
}

function patchSession(groupId: string, id: number, patch: Partial<AiSession>): void {
  const cur = useEditorAi.getState().sessions[groupId];
  if (cur?.id === id) setSession(groupId, { ...cur, ...patch });
}

/** The session's current target range (it moves with edits around it). */
function targetRange(l: Live): IRange | null {
  return l.range.getRange(0);
}

/** Stops a running request of the group's session, if there is one. */
function cancelRunning(l: Live): void {
  const id = l.requestId;
  l.requestId = null;
  if (id) void commands.aiCancelRequest(id).catch(() => undefined);
}

/** Ends the group's AI session: cancels its request and removes its marks. */
export function endAiSession(groupId: string, focus = false): void {
  const l = live.get(groupId);
  if (l) {
    live.delete(groupId);
    cancelRunning(l);
    l.range.clear();
    l.marks.clear();
    for (const s of l.subs) s.dispose();
    if (focus) l.ed.focus();
  }
  if (useEditorAi.getState().sessions[groupId]) setSession(groupId, null);
}

/** The document shown in `ed`, if it is a text document that can be edited. */
function editableDoc(ed: MonacoEditor.IStandaloneCodeEditor) {
  const model = ed.getModel();
  const id = model ? docOfUri(model.uri) : null;
  const doc = id ? useEditor.getState().docs[id] : undefined;
  if (!model || !doc || (doc.viewer !== 'text' && doc.viewer !== 'markdown')) return null;
  return { model, doc };
}

function targetMark(range: IRange): MonacoEditor.IModelDeltaDecoration[] {
  if (range.startLineNumber === range.endLineNumber && range.startColumn === range.endColumn)
    return [];
  return [{ range, options: { className: 'tw-ai-target' } }];
}

function begin(
  groupId: string,
  ed: MonacoEditor.IStandaloneCodeEditor,
  model: MonacoEditor.ITextModel,
  range: IRange,
  mode: AiSession['mode'],
  instruction: string,
): Live {
  endAiSession(groupId);
  const id = ++nextSession;
  const l: Live = {
    id,
    ed,
    model,
    range: ed.createDecorationsCollection([
      {
        range,
        // Typing right next to the target does not make it part of it.
        options: {
          stickiness: monacoIfLoaded()?.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
        },
      },
    ]),
    marks: ed.createDecorationsCollection(targetMark(range)),
    original: model.getValueInRange(range),
    requestId: null,
    subs: [],
  };
  l.subs.push(
    ed.onDidChangeModel(() => endAiSession(groupId)),
    ed.onDidDispose(() => endAiSession(groupId)),
  );
  live.set(groupId, l);
  setSession(groupId, {
    id,
    mode,
    instruction,
    phase: mode === 'explain' ? { kind: 'busy' } : { kind: 'prompt', error: null },
    afterLine: mode === 'explain' ? lastLine(range) : range.startLineNumber - 1,
  });
  return l;
}

/** The last line a range covers (a range that ends at a line's start does not cover it). */
function lastLine(r: IRange): number {
  const empty = r.startLineNumber === r.endLineNumber && r.startColumn === r.endColumn;
  return !empty && r.endColumn === 1 && r.endLineNumber > r.startLineNumber
    ? r.endLineNumber - 1
    : r.endLineNumber;
}

function tooLarge(text: string): boolean {
  if (text.length <= MAX_SELECTION_CHARS) return false;
  toast.error(i18n.t('editorAi.tooLarge', { count: MAX_SELECTION_CHARS }));
  return true;
}

/** Opens the Ask AI prompt at the selection of the group's editor. */
export async function askAi(groupId: string): Promise<void> {
  const ed = editorOfGroup(groupId);
  const target = ed ? editableDoc(ed) : null;
  const sel = ed?.getSelection();
  if (!ed || !target || !sel) return;
  if (target.doc.readOnly) {
    toast.error(i18n.t('editorAi.readOnly'));
    return;
  }
  if (tooLarge(target.model.getValueInRange(sel))) return;
  if (!(await ensureAiReady())) return;
  // The editor may show another document by now.
  if (ed.getModel() !== target.model) return;
  begin(groupId, ed, target.model, sel, 'edit', '');
}

/** Sends the instruction of the group's Ask AI prompt to the model. */
export function submitAi(groupId: string, instruction: string): void {
  const l = live.get(groupId);
  const session = useEditorAi.getState().sessions[groupId];
  const range = l ? targetRange(l) : null;
  if (!l || !session || !range || !instruction.trim()) return;
  cancelRunning(l);
  const { model } = l;
  const selection = model.getValueInRange(range);
  const lines = model.getLineCount();
  // A bounded part of the code around the target: whole lines are cut by the core.
  const beforeStart = Math.max(1, range.startLineNumber - 200);
  const afterEnd = Math.min(lines, range.endLineNumber + 100);
  const before = tailChars(
    model.getValueInRange({
      startLineNumber: beforeStart,
      startColumn: 1,
      endLineNumber: range.startLineNumber,
      endColumn: range.startColumn,
    }),
    CONTEXT_BEFORE_CHARS,
  );
  const after = headChars(
    model.getValueInRange({
      startLineNumber: range.endLineNumber,
      startColumn: range.endColumn,
      endLineNumber: afterEnd,
      endColumn: model.getLineMaxColumn(afterEnd),
    }),
    CONTEXT_AFTER_CHARS,
  );
  const docId = docOfUri(model.uri);
  const doc = docId ? useEditor.getState().docs[docId] : undefined;
  const requestId = newRequestId();
  l.requestId = requestId;
  l.original = selection;
  l.marks.set(targetMark(range));
  patchSession(groupId, l.id, {
    instruction,
    phase: { kind: 'busy' },
    afterLine: range.startLineNumber - 1,
  });
  commands
    .aiEditCode(
      {
        instruction: instruction.trim(),
        languageId: model.getLanguageId(),
        fileName: doc?.name ?? '',
        selection,
        before,
        after,
      },
      requestId,
    )
    .then(
      (edit) => {
        if (l.requestId !== requestId || live.get(groupId) !== l) return;
        l.requestId = null;
        const now = targetRange(l);
        if (!now) return;
        const code = fitReplacement(selection, edit.code);
        const diff = lineDiff(splitLines(selection), splitLines(code));
        l.marks.set(
          [...diff.removed].map((i) => ({
            range: {
              startLineNumber: now.startLineNumber + i,
              startColumn: 1,
              endLineNumber: now.startLineNumber + i,
              endColumn: model.getLineMaxColumn(now.startLineNumber + i),
            },
            options: {
              isWholeLine: true,
              className: 'tw-ai-removed',
              inlineClassName: 'tw-ai-removed-text',
            },
          })),
        );
        patchSession(groupId, l.id, {
          phase: {
            kind: 'review',
            code,
            explanation: edit.explanation,
            added: [...diff.added],
          },
          afterLine: lastLine(now),
        });
      },
      (e: unknown) => {
        if (l.requestId !== requestId || live.get(groupId) !== l) return;
        l.requestId = null;
        // Cancelled by the user: the prompt is back already.
        if (isCmdError(e) && e.code === 'cancelled') return;
        patchSession(groupId, l.id, { phase: { kind: 'prompt', error: errorMessage(e) } });
      },
    );
}

/** Esc while the model works: stops it and goes back to the prompt (or closes). */
export function cancelAi(groupId: string): void {
  const l = live.get(groupId);
  const session = useEditorAi.getState().sessions[groupId];
  if (!l || !session) return;
  if (session.mode === 'explain') {
    endAiSession(groupId, true);
    return;
  }
  cancelRunning(l);
  const range = targetRange(l);
  if (range) l.marks.set(targetMark(range));
  patchSession(groupId, l.id, {
    phase: { kind: 'prompt', error: null },
    afterLine: range ? range.startLineNumber - 1 : session.afterLine,
  });
}

/** Applies the proposal of the group's session as one undoable edit. */
export function acceptAi(groupId: string): void {
  const l = live.get(groupId);
  const session = useEditorAi.getState().sessions[groupId];
  const range = l ? targetRange(l) : null;
  if (!l || session?.phase.kind !== 'review' || !range) return;
  const { ed, model } = l;
  if (ed.getModel() !== model) {
    endAiSession(groupId);
    return;
  }
  if (model.getValueInRange(range) !== l.original) {
    // Edited while the model worked: the proposal no longer fits.
    toast.error(i18n.t('editorAi.changedMeanwhile'));
    endAiSession(groupId, true);
    return;
  }
  const code = session.phase.code;
  const start = model.getOffsetAt({ lineNumber: range.startLineNumber, column: range.startColumn });
  ed.pushUndoStop();
  ed.executeEdits('termwire-ai', [{ range, text: code, forceMoveMarkers: true }]);
  ed.pushUndoStop();
  endAiSession(groupId);
  const from = model.getPositionAt(start);
  const to = model.getPositionAt(start + code.length);
  ed.setSelection({
    startLineNumber: from.lineNumber,
    startColumn: from.column,
    endLineNumber: to.lineNumber,
    endColumn: to.column,
  });
  ed.revealRangeInCenterIfOutsideViewport({
    startLineNumber: from.lineNumber,
    startColumn: from.column,
    endLineNumber: to.lineNumber,
    endColumn: to.column,
  });
  ed.focus();
}

/** Explains the selection (or the cursor's line) of the group's editor. */
export async function explainAi(groupId: string): Promise<void> {
  const ed = editorOfGroup(groupId);
  const model = ed?.getModel();
  let sel = ed?.getSelection();
  if (!ed || !model || !sel) return;
  if (sel.isEmpty()) {
    const line = sel.startLineNumber;
    if (!model.getLineContent(line).trim()) {
      toast(i18n.t('editorAi.selectCode'));
      return;
    }
    sel = sel.setStartPosition(line, 1).setEndPosition(line, model.getLineMaxColumn(line));
  }
  const code = model.getValueInRange(sel);
  if (tooLarge(code)) return;
  if (!(await ensureAiReady())) return;
  if (ed.getModel() !== model) return;
  const docId = docOfUri(model.uri);
  const doc = docId ? useEditor.getState().docs[docId] : undefined;
  const l = begin(groupId, ed, model, sel, 'explain', '');
  const requestId = newRequestId();
  l.requestId = requestId;
  commands.aiExplainCode(model.getLanguageId(), doc?.name ?? '', code, requestId).then(
    (text) => {
      if (l.requestId !== requestId || live.get(groupId) !== l) return;
      l.requestId = null;
      patchSession(groupId, l.id, { phase: { kind: 'explain', text, error: null } });
    },
    (e: unknown) => {
      if (l.requestId !== requestId || live.get(groupId) !== l) return;
      l.requestId = null;
      if (isCmdError(e) && e.code === 'cancelled') return;
      patchSession(groupId, l.id, {
        phase: { kind: 'explain', text: '', error: errorMessage(e) },
      });
    },
  );
}

/** A diagnostic to fix: where it is (1-based lines) and what it says. */
export interface FixRequest extends FixTarget {
  endLine: number;
}

/** Asks the model to fix a diagnostic in the group's editor (the lines it covers). */
export async function fixWithAi(groupId: string, problem: FixRequest): Promise<void> {
  const ed = editorOfGroup(groupId);
  const target = ed ? editableDoc(ed) : null;
  if (!ed || !target) return;
  if (target.doc.readOnly) {
    toast.error(i18n.t('editorAi.readOnly'));
    return;
  }
  const { model } = target;
  const lines = wholeLines(problem.line, problem.endLine, model.getLineCount());
  const range: IRange = {
    startLineNumber: lines.start,
    startColumn: 1,
    endLineNumber: lines.end,
    endColumn: model.getLineMaxColumn(lines.end),
  };
  if (tooLarge(model.getValueInRange(range))) return;
  if (!(await ensureAiReady())) return;
  if (ed.getModel() !== model) return;
  ed.setSelection(range);
  ed.revealRangeInCenterIfOutsideViewport(range);
  const instruction = fixInstruction(problem);
  begin(groupId, ed, model, range, 'fix', instruction);
  submitAi(groupId, instruction);
}

/** Waits until a group of editor tab `tabId` shows document `docId` in its editor. */
async function editorShowing(tabId: string, docId: string): Promise<string | null> {
  for (let i = 0; i < 100; i++) {
    const w = useEditor.getState().workspaces[tabId];
    const model = modelOf(docId);
    if (w && model) {
      const g = activeGroup(w);
      if (g.active === docId && editorOfGroup(g.id)?.getModel() === model) return g.id;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  return null;
}

/** "Fix with AI" in the Problems panel: shows the document, then asks for a fix. */
export async function fixProblemInTab(
  tabId: string,
  docId: string,
  problem: FixRequest,
  show: () => void,
): Promise<void> {
  show();
  const groupId = await editorShowing(tabId, docId);
  if (groupId) await fixWithAi(groupId, problem);
}
