// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * State of the built-in editor. Every editor pane (a pane of a split, or an editor tab on its
 * own) has an optional root folder and its open documents, shown one at a time. Documents are
 * shared between panes: the same file open in two panes is one document (one Monaco model), so
 * an edit shows in both. The text itself lives in Monaco models (documents.ts), not here.
 */
import { create } from 'zustand';

import type { FsSource, GitHubRepo } from '@/lib/ipc';
import type { FileRef } from '@/stores/app';

import { containerKey } from '../containers/model';

import { localPathKey } from './fileUri';
import type { ViewerKind } from './fileTypes';

/** What the quick-open dialog lists: files, languages, tasks, or the active file's commits. */
export type QuickOpenMode = 'files' | 'languages' | 'tasks' | 'history';

/** One side of a comparison: another document, or fixed text (the file as it is on disk). */
export type DiffSide =
  { kind: 'doc'; docId: string } | { kind: 'text'; text: string; label: string; language: string };

/** The conflicted file a merge document resolves: its repository, and its path in it. */
export interface MergeTarget {
  source: FsSource;
  root: string;
  path: string;
}

/**
 * The pull request a pull request document shows: on which GitHub repository, and the local
 * repository it was opened from (to check it out, and to read files from), if any.
 */
export interface PullTarget {
  repo: GitHubRepo;
  number: number;
  local: { source: FsSource; root: string } | null;
}

/** The repository a document for opening a pull request is for (from its current branch). */
export interface NewPullTarget {
  source: FsSource;
  root: string;
}

export interface EditorDoc {
  /**
   * `docKey` of the file, `untitled:<n>`, `diff:<…>` for a comparison, `merge:<docKey>` for
   * the merge of a conflicted file, `pull:<host>/<owner>/<name>#<number>` for a pull request, or
   * `newpull:<repository key>` for opening one.
   */
  id: string;
  /** Where the file lives; `null` for a new file that was never saved. */
  ref: FileRef | null;
  name: string;
  /** How the document is shown (a CSV can be switched to `text`, an image to its source…). */
  viewer: ViewerKind | 'diff' | 'merge' | 'pull' | 'newPull';
  /** For `diff` documents: what is compared (left: original, right: modified). */
  diff: { original: DiffSide; modified: string } | null;
  /** For `merge` documents: the conflicted file. */
  merge: MergeTarget | null;
  /** For `pull` documents: the pull request. */
  pull: PullTarget | null;
  /** For `newPull` documents: the repository to open a pull request from. */
  newPull: NewPullTarget | null;
  /** Monaco language id (text documents). */
  language: string;
  state: 'loading' | 'ready' | 'error';
  error: string | null;
  dirty: boolean;
  saving: boolean;
  /** The file's version (size + modification time) when it was last read or saved. */
  version: string | null;
  encoding: string;
  eol: 'LF' | 'CRLF';
  readOnly: boolean;
  /** Binary (shown in the hex view) or over the size limit (hex view, read-only). */
  binary: boolean;
  tooLarge: boolean;
  size: number | null;
  /** The file changed on disk since it was read (another program, a `git pull`…). */
  changedOnDisk: boolean;
  /** The file was deleted or moved away since it was read. */
  deleted: boolean;
  /** Where to put the cursor once the document is shown (`line`, `column` 1-based). */
  reveal: { line: number; column: number } | null;
}

/**
 * An editor pane (a pane of a split, or an editor tab on its own): its folder and its open
 * documents, in tab order.
 */
export interface EditorPaneState {
  /** The folder the pane works in (quick open, tasks, save as); `null` for loose files. */
  root: FileRef | null;
  /** Open documents, in tab order. */
  docs: string[];
  active: string | null;
  /** The preview document: replaced by the next file opened with a single click. */
  preview: string | null;
}

interface EditorState {
  docs: Record<string, EditorDoc>;
  /** Editor panes, by the id of their tab. */
  panes: Record<string, EditorPaneState>;
  /** Recently opened files, newest first. */
  recent: FileRef[];
  /** The quick-open dialog is showing for this editor pane. */
  quickOpen: { tabId: string; mode: QuickOpenMode } | null;
  /** Errors and warnings in open documents (the Problems badge). */
  problemCount: number;
}

const MAX_RECENT = 50;

let counter = 0;
const nextId = (prefix: string) => `${prefix}-${String(++counter)}-${Date.now().toString(36)}`;

export const useEditor = create<EditorState>()(() => ({
  docs: {},
  panes: {},
  recent: [],
  quickOpen: null,
  problemCount: 0,
}));

/** A stable key for a file source. */
export function sourceKey(source: FsSource): string {
  switch (source.type) {
    case 'local':
      return 'local';
    case 'remote':
      return `host:${source.hostId}`;
    case 'session':
      return `session:${source.sessionId}`;
    case 'container':
      return `container:${containerKey(source)}`;
  }
}

/** The document id of a file. */
export function docKey(ref: FileRef): string {
  // One document per file, however its path is spelled (Windows: `C:\a.ts`, `c:/A.ts`).
  const path = ref.source.type === 'local' ? localPathKey(ref.path) : ref.path;
  return `${sourceKey(ref.source)}\n${path}`;
}

export function sameSource(a: FsSource, b: FsSource): boolean {
  return sourceKey(a) === sourceKey(b);
}

export { without };

/** A new, empty editor pane. */
export function emptyPane(root: FileRef | null): EditorPaneState {
  return { root, docs: [], active: null, preview: null };
}

export function paneState(id: string): EditorPaneState | undefined {
  return useEditor.getState().panes[id];
}

export function updatePane(id: string, fn: (p: EditorPaneState) => EditorPaneState): void {
  useEditor.setState((s) => {
    const p = s.panes[id];
    return p ? { panes: { ...s.panes, [id]: fn(p) } } : s;
  });
}

export function updateDoc(id: string, patch: Partial<EditorDoc>): void {
  useEditor.setState((s) => {
    const d = s.docs[id];
    return d ? { docs: { ...s.docs, [id]: { ...d, ...patch } } } : s;
  });
}

/** Creates the state of editor pane `id` (with folder `root`) if it has none yet. */
export function ensurePane(id: string, root: FileRef | null): void {
  if (useEditor.getState().panes[id]) return;
  useEditor.setState((s) => ({ panes: { ...s.panes, [id]: emptyPane(root) } }));
}

/** The document editor pane `id` shows. */
export function activeDocId(id: string): string | null {
  return paneState(id)?.active ?? null;
}

/** Every document id shown in any editor pane (and the files open comparisons use). */
export function openDocIds(state = useEditor.getState()): Set<string> {
  const ids = new Set<string>();
  for (const p of Object.values(state.panes)) for (const d of p.docs) ids.add(d);
  for (const id of [...ids]) {
    const diff = state.docs[id]?.diff;
    if (!diff) continue;
    ids.add(diff.modified);
    if (diff.original.kind === 'doc') ids.add(diff.original.docId);
  }
  return ids;
}

/** `p` showing document `docId` (see {@link showDoc}). */
export function withDoc(p: EditorPaneState, docId: string, preview: boolean): EditorPaneState {
  if (p.docs.includes(docId)) {
    // Opening a previewed file for good (double-click, edit) pins it.
    return { ...p, active: docId, preview: p.preview === docId && !preview ? null : p.preview };
  }
  let docs = [...p.docs];
  const at = p.active ? docs.indexOf(p.active) + 1 : docs.length;
  if (preview && p.preview && p.preview !== docId) {
    const i = docs.indexOf(p.preview);
    if (i >= 0) {
      docs[i] = docId;
      return { ...p, docs, active: docId, preview: docId };
    }
  }
  docs = [...docs.slice(0, at), docId, ...docs.slice(at)];
  return { ...p, docs, active: docId, preview: preview ? docId : p.preview };
}

/**
 * Shows document `docId` in editor pane `id`. `preview` puts it in the pane's preview slot,
 * replacing the previous preview document.
 */
export function showDoc(id: string, docId: string, preview: boolean): void {
  updatePane(id, (p) => withDoc(p, docId, preview));
}

/** Makes a preview document a normal one (it was edited or double-clicked). */
export function pinDoc(id: string, docId: string): void {
  updatePane(id, (p) => (p.preview === docId ? { ...p, preview: null } : p));
}

/** Pins `docId` in every pane where it is the preview (after an edit). */
export function pinEverywhere(docId: string): void {
  useEditor.setState((s) => {
    if (!Object.values(s.panes).some((p) => p.preview === docId)) return s;
    const panes = Object.fromEntries(
      Object.entries(s.panes).map(([id, p]) => [
        id,
        p.preview === docId ? { ...p, preview: null } : p,
      ]),
    );
    return { panes };
  });
}

/** `p` without document `docId`; the neighbouring document becomes active. */
export function withoutDoc(p: EditorPaneState, docId: string): EditorPaneState {
  const i = p.docs.indexOf(docId);
  if (i < 0) return p;
  const docs = p.docs.filter((d) => d !== docId);
  const active = p.active === docId ? (docs[Math.min(i, docs.length - 1)] ?? null) : p.active;
  return { ...p, docs, active, preview: p.preview === docId ? null : p.preview };
}

/** Removes `docId` from editor pane `id` (a pane left empty is closed by its owner). */
export function removeFromPane(id: string, docId: string): void {
  updatePane(id, (p) => withoutDoc(p, docId));
}

/** Moves document `docId` within pane `id` to just before `beforeId` (or last). */
export function reorderDoc(id: string, docId: string, beforeId: string | null): void {
  updatePane(id, (p) => {
    if (!p.docs.includes(docId) || docId === beforeId) return p;
    const docs = p.docs.filter((d) => d !== docId);
    const at = beforeId ? docs.indexOf(beforeId) : -1;
    docs.splice(at >= 0 ? at : docs.length, 0, docId);
    return { ...p, docs };
  });
}

/**
 * Moves document `docId` from pane `from` to pane `to` (just before `beforeId`, or last), where
 * it becomes active. The source pane may be left empty.
 */
export function moveDoc(from: string, to: string, docId: string, beforeId: string | null): void {
  if (from === to) {
    reorderDoc(to, docId, beforeId);
    return;
  }
  useEditor.setState((s) => {
    const a = s.panes[from];
    const b = s.panes[to];
    if (!a || !b) return s;
    const docs = b.docs.filter((d) => d !== docId);
    const at = beforeId ? docs.indexOf(beforeId) : -1;
    docs.splice(at >= 0 ? at : docs.length, 0, docId);
    return {
      panes: {
        ...s.panes,
        [from]: withoutDoc(a, docId),
        [to]: { ...b, docs, active: docId, preview: b.preview === docId ? null : b.preview },
      },
    };
  });
}

export function addDoc(doc: EditorDoc): void {
  useEditor.setState((s) => (s.docs[doc.id] ? s : { docs: { ...s.docs, [doc.id]: doc } }));
}

/** `record` without key `key`. */
function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));
}

export function removeDoc(id: string): void {
  useEditor.setState((s) => (s.docs[id] ? { docs: without(s.docs, id) } : s));
}

/** Re-keys a document (after "Save as" gave it another file) everywhere it is open. */
export function renameDoc(oldId: string, doc: EditorDoc): void {
  useEditor.setState((s) => {
    const docs = { ...without(s.docs, oldId), [doc.id]: doc };
    const swap = (d: string) => (d === oldId ? doc.id : d);
    const panes = Object.fromEntries(
      Object.entries(s.panes).map(([id, p]) => [
        id,
        {
          ...p,
          docs: [...new Set(p.docs.map(swap))],
          active: p.active === null ? null : swap(p.active),
          preview: p.preview === null ? null : swap(p.preview),
        },
      ]),
    );
    return { docs, panes };
  });
}

export function rememberRecent(ref: FileRef): void {
  useEditor.setState((s) => ({
    recent: [ref, ...s.recent.filter((r) => docKey(r) !== docKey(ref))].slice(0, MAX_RECENT),
  }));
}

/** Drops an editor pane (it was closed). Documents nobody shows any more are returned. */
export function dropPane(id: string): string[] {
  const before = openDocIds();
  useEditor.setState((s) => ({
    panes: without(s.panes, id),
    quickOpen: s.quickOpen?.tabId === id ? null : s.quickOpen,
  }));
  const after = openDocIds();
  return [...before].filter((d) => !after.has(d));
}

/** Forgets an editor pane that never made it into the tab list (its documents stay). */
export function discardPane(id: string): void {
  useEditor.setState((s) => (s.panes[id] ? { panes: without(s.panes, id) } : s));
}

/** Forgets everything (on vault lock). */
export function resetEditor(): void {
  useEditor.setState({ docs: {}, panes: {}, recent: [], quickOpen: null, problemCount: 0 });
}

export { nextId as editorId };
