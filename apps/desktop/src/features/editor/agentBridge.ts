// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The editor's side of the AI agent tools (`src-tauri/src/agent/tools/editor.rs`). The core
 * asks over `agent://editor` — list the open files, read a document's text with its unsaved
 * changes, open a file, propose a change, report problems — and the editor answers with
 * `agent_editor_respond`. Host scope, approvals, limits and secret masking are the core's job;
 * this only reports what is open and shows proposals.
 *
 * A proposal is a comparison (the document on the left, the agent's text on the right) with
 * Accept and Reject (`AgentProposalBar`). Nothing reaches the document without the user's
 * click: accepting applies the change as one undoable edit and leaves it unsaved, unless the
 * user picks "Accept and save".
 */
import { listen } from '@tauri-apps/api/event';
import { toast } from 'sonner';
import { create } from 'zustand';

import {
  commands,
  errorMessage,
  type AgentEditorRequest,
  type AgentEditorResponse,
  type EditorFile,
  type EditorOp,
  type EditorPosition,
  type EditorSelection,
} from '@/lib/ipc';
import i18n from '@/lib/i18n';
import { useApp, type FileRef } from '@/stores/app';

import { EDITOR_DONE_EVENT, EDITOR_EVENT } from '../agents/events';
import { minimalEdit, positionAt } from './agentEdits';
import { editorOfGroup } from './CodeEditor';
import { showDiff } from './diff';
import { collect, ensureDoc, ensureLoaded, modelOf, newSnapshot, saveDoc } from './documents';
import { monacoIfLoaded } from './monaco/loader';
import { openInEditor } from './open';
import { useProblems } from './problems';
import {
  activeDocId,
  docKey,
  openDocIds,
  removeDoc,
  removeFromGroup,
  useEditor,
  type EditorDoc,
} from './store';

/** A change an agent proposed, shown as comparison `diffId`. */
export interface AgentProposal {
  requestId: string;
  /** The agent's name as it reports it (not verified). */
  client: string;
  description: string | null;
  ref: FileRef;
  /** The document the change is for, and the read-only document with the proposed text. */
  docId: string;
  snapshotId: string;
  name: string;
  text: string;
}

/** Open proposals by the id of their comparison. */
export const useProposals = create<{ byDiff: Record<string, AgentProposal> }>()(() => ({
  byDiff: {},
}));

/** Answers proposals wait for, by request id. */
const answers = new Map<string, (r: AgentEditorResponse) => void>();

/** How long a document the agent had read into the editor (not shown) is kept. */
const KEEP_LOADED_MS = 30_000;
const LOAD_TIMEOUT_MS = 50_000;

function refOf(file: EditorFile): FileRef {
  return { source: file.source, path: file.path };
}

/** Workspaces with the active app tab first. */
function workspacesByActivity(): [
  string,
  ReturnType<typeof useEditor.getState>['workspaces'][string],
][] {
  const active = useApp.getState().activeTab;
  return Object.entries(useEditor.getState().workspaces).sort(
    ([a], [b]) => Number(b === active) - Number(a === active),
  );
}

/** The editor tab showing document `docId`, preferring the active one. */
function tabShowing(docId: string): string | null {
  for (const [tabId, w] of workspacesByActivity())
    if (w.groups.some((g) => g.docs.includes(docId))) return tabId;
  return null;
}

/** Cursor and selection of document `docId` in an editor that shows it. */
function caretOf(docId: string): {
  cursor: EditorPosition | null;
  selection: EditorSelection | null;
} {
  const model = modelOf(docId);
  if (model) {
    for (const [, w] of workspacesByActivity()) {
      const groups = [...w.groups].sort(
        (a, b) => Number(b.id === w.activeGroup) - Number(a.id === w.activeGroup),
      );
      for (const g of groups) {
        if (g.active !== docId) continue;
        const ed = editorOfGroup(g.id);
        if (ed?.getModel() !== model) continue;
        const pos = ed.getPosition();
        const sel = ed.getSelection();
        return {
          cursor: pos ? { line: pos.lineNumber, column: pos.column } : null,
          selection:
            sel && !sel.isEmpty()
              ? {
                  startLine: sel.startLineNumber,
                  startColumn: sel.startColumn,
                  endLine: sel.endLineNumber,
                  endColumn: sel.endColumn,
                }
              : null,
        };
      }
    }
  }
  return { cursor: null, selection: null };
}

/** The files open in editor tabs (not comparisons, new files or snapshots). */
export function listOpenFiles(): AgentEditorResponse {
  const state = useEditor.getState();
  const { activeTab, tabs } = useApp.getState();
  const inEditor = tabs.some((t) => t.id === activeTab && t.kind === 'editor');
  const active = inEditor && activeTab ? activeDocId(activeTab) : null;
  const shown = new Set<string>();
  for (const w of Object.values(state.workspaces))
    for (const g of w.groups) for (const id of g.docs) shown.add(id);
  const docs = [...shown].flatMap((id) => {
    const d = state.docs[id];
    if (!d?.ref || d.viewer === 'diff') return [];
    return [
      {
        source: d.ref.source,
        path: d.ref.path,
        language: d.language,
        viewer: d.viewer,
        dirty: d.dirty,
        readOnly: d.readOnly,
        active: id === active,
        cursorLine: caretOf(id).cursor?.line ?? null,
      },
    ];
  });
  return { kind: 'docs', docs };
}

/** Resolves once document `id` has loaded (or failed). */
function whenLoaded(id: string): Promise<EditorDoc> {
  return new Promise((resolve, reject) => {
    let unsubscribe: (() => void) | null = null;
    const timer = setTimeout(() => {
      unsubscribe?.();
      reject(new Error('the file took too long to load'));
    }, LOAD_TIMEOUT_MS);
    const check = (docs: Record<string, EditorDoc>): boolean => {
      const d = docs[id];
      if (d?.state === 'loading') return false;
      clearTimeout(timer);
      unsubscribe?.();
      if (d) resolve(d);
      else reject(new Error('the file was closed'));
      return true;
    };
    if (check(useEditor.getState().docs)) return;
    unsubscribe = useEditor.subscribe((s) => {
      check(s.docs);
    });
  });
}

/** The current text of a document (line breaks as `\n`), with cursor and selection. */
async function readText(file: EditorFile, load: boolean): Promise<AgentEditorResponse> {
  const ref = refOf(file);
  let id = docKey(ref);
  const open = Boolean(useEditor.getState().docs[id]);
  if (!open) {
    if (!load) throw new Error(`${file.path} is not open in the editor`);
    // Read without showing it (nor adding it to the recent files); let go again later
    // unless a proposal (or the user) shows it by then.
    id = ensureDoc(ref, 'text', true);
    setTimeout(() => {
      if (!openDocIds().has(id)) collect([id]);
    }, KEEP_LOADED_MS);
  }
  ensureLoaded(id);
  const doc = await whenLoaded(id);
  if (doc.state === 'error') throw new Error(doc.error ?? `${file.path} could not be read`);
  const model = modelOf(id);
  const monaco = monacoIfLoaded();
  if (!model || !monaco)
    throw new Error(`${file.path} is not a text file (shown as ${doc.viewer})`);
  return {
    kind: 'text',
    text: {
      text: model.getValue(monaco.editor.EndOfLinePreference.LF),
      language: doc.language,
      dirty: doc.dirty,
      readOnly: doc.readOnly || doc.tooLarge || doc.binary,
      eol: doc.eol,
      ...caretOf(id),
    },
  };
}

/** Problems of the open documents, by file. */
export function openFileProblems(): AgentEditorResponse {
  const byUri = useProblems.getState().byUri;
  const files = Object.values(useEditor.getState().docs).flatMap((doc) => {
    const model = doc.ref ? modelOf(doc.id) : null;
    const list = model ? byUri[model.uri.toString()] : undefined;
    if (!doc.ref || !list?.length) return [];
    return [
      {
        file: { source: doc.ref.source, path: doc.ref.path },
        problems: list.map((p) => ({
          line: p.line,
          column: p.column,
          severity: p.severity,
          message: p.message,
          source: p.source,
          code: p.code,
        })),
      },
    ];
  });
  return { kind: 'diagnostics', files };
}

/** Shows the agent's `text` for `file` next to the document; resolves once the user decided. */
function propose(
  req: AgentEditorRequest,
  file: EditorFile,
  text: string,
  description: string | null,
): Promise<AgentEditorResponse> {
  const ref = refOf(file);
  const docId = docKey(ref);
  const doc = useEditor.getState().docs[docId];
  if (!doc || !modelOf(docId)) throw new Error(`${file.path} is not loaded in the editor`);
  const snapshotId = newSnapshot(
    i18n.t('agents.editor.proposedName', { name: doc.name }),
    text,
    doc.language,
  );
  const diffId = `diff:agent\n${req.id}`;
  showDiff(
    diffId,
    i18n.t('agents.editor.proposalTab', { name: doc.name }),
    { kind: 'doc', docId },
    snapshotId,
    tabShowing(docId) ?? undefined,
  );
  return new Promise((resolve) => {
    answers.set(req.id, resolve);
    // Registered once the comparison shows: from now on, closing it rejects the proposal.
    useProposals.setState((s) => ({
      byDiff: {
        ...s.byDiff,
        [diffId]: {
          requestId: req.id,
          client: req.client,
          description,
          ref,
          docId,
          snapshotId,
          name: doc.name,
          text,
        },
      },
    }));
  });
}

function forget(diffId: string): void {
  useProposals.setState((s) => ({
    byDiff: Object.fromEntries(Object.entries(s.byDiff).filter(([k]) => k !== diffId)),
  }));
}

/** Closes the comparison of a proposal and lets go of what only it showed. */
function closeComparison(diffId: string, p: AgentProposal): void {
  for (const [tabId, w] of Object.entries(useEditor.getState().workspaces))
    for (const g of w.groups) if (g.docs.includes(diffId)) removeFromGroup(tabId, g.id, diffId);
  removeDoc(diffId);
  collect([p.snapshotId]);
  // A document with unsaved changes is never let go here (it is shown, or the user decides).
  if (!useEditor.getState().docs[p.docId]?.dirty) collect([p.docId]);
}

/** Replaces the document's text with `text` as one step to undo (the cursor stays). */
function applyText(docId: string, text: string): boolean {
  const model = modelOf(docId);
  const monaco = monacoIfLoaded();
  if (!model || model.isDisposed() || !monaco) return false;
  const current = model.getValue(monaco.editor.EndOfLinePreference.LF);
  const edit = minimalEdit(current, text);
  if (!edit) return true;
  const from = positionAt(current, edit.start);
  const to = positionAt(current, edit.end);
  model.pushStackElement();
  model.pushEditOperations(
    [],
    [
      {
        range: {
          startLineNumber: from.line,
          startColumn: from.column,
          endLineNumber: to.line,
          endColumn: to.column,
        },
        text: edit.text.replace(/\n/g, model.getEOL()),
      },
    ],
    () => null,
  );
  model.pushStackElement();
  return true;
}

/** The user's answer to the proposal shown as comparison `diffId`. */
export async function settleProposal(
  diffId: string,
  decision: 'accept' | 'acceptSave' | 'reject',
): Promise<void> {
  const p = useProposals.getState().byDiff[diffId];
  if (!p) return;
  forget(diffId);
  const answer = answers.get(p.requestId);
  answers.delete(p.requestId);
  if (decision === 'reject') {
    closeComparison(diffId, p);
    answer?.({ kind: 'proposal', outcome: 'rejected', saved: false });
    return;
  }
  const tabId = tabShowing(diffId);
  if (!applyText(p.docId, p.text)) {
    closeComparison(diffId, p);
    answer?.({ kind: 'error', message: 'The file was closed before the change was applied.' });
    return;
  }
  // Show the changed file where the comparison was, so the user can review and save it.
  openInEditor({ ...p.ref, tabId: tabId ?? undefined });
  closeComparison(diffId, p);
  const saved = decision === 'acceptSave' ? await saveDoc(p.docId) : false;
  answer?.({ kind: 'proposal', outcome: 'accepted', saved });
}

/** The agent stopped waiting (or the proposal timed out): close it without an answer. */
function withdraw(requestId: string): void {
  const entry = Object.entries(useProposals.getState().byDiff).find(
    ([, p]) => p.requestId === requestId,
  );
  if (!entry) return;
  const [diffId, p] = entry;
  forget(diffId);
  answers.delete(requestId);
  closeComparison(diffId, p);
  toast.info(i18n.t('agents.editor.withdrawn', { name: p.name }));
}

/** A proposal whose comparison the user closed is rejected. */
function watchClosed(): () => void {
  return useEditor.subscribe((s) => {
    const byDiff = useProposals.getState().byDiff;
    if (Object.keys(byDiff).length === 0) return;
    const open = openDocIds(s);
    for (const diffId of Object.keys(byDiff))
      if (!open.has(diffId)) void settleProposal(diffId, 'reject');
  });
}

function run(req: AgentEditorRequest): Promise<AgentEditorResponse> | AgentEditorResponse {
  const op: EditorOp = req.op;
  switch (op.kind) {
    case 'list':
      return listOpenFiles();
    case 'read':
      return readText(op.file, op.load);
    case 'open':
      openInEditor({
        ...refOf(op.file),
        line: op.line ?? undefined,
        column: op.column ?? undefined,
      });
      return { kind: 'opened' };
    case 'propose':
      return propose(req, op.file, op.text, op.description);
    case 'diagnostics':
      return openFileProblems();
  }
}

async function handle(req: AgentEditorRequest): Promise<void> {
  let response: AgentEditorResponse;
  try {
    response = await run(req);
  } catch (e) {
    response = { kind: 'error', message: errorMessage(e) };
  }
  commands.agentEditorRespond(req.id, response).catch(() => {
    // The agent stopped waiting, or it timed out; nothing to do.
  });
}

let installed = 0;
let teardown: (() => void) | null = null;

/** Answers agents' editor requests while mounted (once, however often it is called). */
export function installAgentEditorBridge(): () => void {
  installed++;
  if (installed === 1) {
    const unlisten: (() => void)[] = [watchClosed()];
    let cancelled = false;
    const keep = (u: () => void) => (cancelled ? u() : unlisten.push(u));
    void listen<AgentEditorRequest>(EDITOR_EVENT, (e) => void handle(e.payload)).then(keep);
    void listen<string>(EDITOR_DONE_EVENT, (e) => {
      withdraw(e.payload);
    }).then(keep);
    teardown = () => {
      cancelled = true;
      unlisten.forEach((u) => {
        u();
      });
    };
  }
  return () => {
    installed--;
    if (installed === 0) {
      teardown?.();
      teardown = null;
    }
  };
}
