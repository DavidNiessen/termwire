// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * State of the built-in editor. Every editor tab is a workspace: an optional root folder, the
 * editor groups side by side (each with its open documents) and the sidebar. Documents are
 * shared between workspaces: the same file open in two tabs is one document (one Monaco model),
 * so an edit shows in both. The text itself lives in Monaco models (documents.ts), not here.
 */
import { create } from 'zustand';

import type { FsSource } from '@/lib/ipc';
import type { FileRef } from '@/stores/app';

import type { ViewerKind } from './fileTypes';

export type SidebarView = 'explorer' | 'search' | 'git' | 'outline' | 'problems';

/** What the quick-open dialog lists: files, languages, tasks, or the active file's commits. */
export type QuickOpenMode = 'files' | 'languages' | 'tasks' | 'history';

/** One side of a comparison: another document, or fixed text (the file as it is on disk). */
export type DiffSide =
  { kind: 'doc'; docId: string } | { kind: 'text'; text: string; label: string; language: string };

export interface EditorDoc {
  /** `docKey` of the file, `untitled:<n>`, or `diff:<…>` for a comparison. */
  id: string;
  /** Where the file lives; `null` for a new file that was never saved. */
  ref: FileRef | null;
  name: string;
  /** How the document is shown (a CSV can be switched to `text`, an image to its source…). */
  viewer: ViewerKind | 'diff';
  /** For `diff` documents: what is compared (left: original, right: modified). */
  diff: { original: DiffSide; modified: string } | null;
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

export interface EditorGroup {
  id: string;
  /** Open documents, in tab order. */
  docs: string[];
  active: string | null;
  /** The preview document: replaced by the next file opened with a single click. */
  preview: string | null;
}

export interface EditorWorkspace {
  root: FileRef | null;
  groups: EditorGroup[];
  activeGroup: string;
  /** The sidebar's view, or `null` when it is hidden. */
  sidebar: SidebarView | null;
  sidebarWidth: number;
  /** Relative widths of the groups (sum 1). */
  sizes: number[];
}

interface EditorState {
  docs: Record<string, EditorDoc>;
  workspaces: Record<string, EditorWorkspace>;
  /** Recently opened files, newest first. */
  recent: FileRef[];
  /** The quick-open dialog is showing for this workspace. */
  quickOpen: { tabId: string; mode: QuickOpenMode } | null;
  /** Errors and warnings in open documents (the Problems badge). */
  problemCount: number;
}

export const MAX_GROUPS = 4;
const MAX_RECENT = 50;
export const SIDEBAR_WIDTH = 260;

let counter = 0;
const nextId = (prefix: string) => `${prefix}-${String(++counter)}-${Date.now().toString(36)}`;

export const useEditor = create<EditorState>()(() => ({
  docs: {},
  workspaces: {},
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
  }
}

/** The document id of a file. */
export function docKey(ref: FileRef): string {
  return `${sourceKey(ref.source)}\n${ref.path}`;
}

export function sameSource(a: FsSource, b: FsSource): boolean {
  return sourceKey(a) === sourceKey(b);
}

function newGroup(): EditorGroup {
  return { id: nextId('group'), docs: [], active: null, preview: null };
}

/** A new, empty workspace. */
export { without };

export function emptyWorkspace(root: FileRef | null): EditorWorkspace {
  const g = newGroup();
  return {
    root,
    groups: [g],
    activeGroup: g.id,
    sidebar: root ? 'explorer' : null,
    sidebarWidth: SIDEBAR_WIDTH,
    sizes: [1],
  };
}

export function workspace(tabId: string): EditorWorkspace | undefined {
  return useEditor.getState().workspaces[tabId];
}

export function updateWorkspace(tabId: string, fn: (w: EditorWorkspace) => EditorWorkspace): void {
  useEditor.setState((s) => {
    const w = s.workspaces[tabId];
    return w ? { workspaces: { ...s.workspaces, [tabId]: fn(w) } } : s;
  });
}

export function updateDoc(id: string, patch: Partial<EditorDoc>): void {
  useEditor.setState((s) => {
    const d = s.docs[id];
    return d ? { docs: { ...s.docs, [id]: { ...d, ...patch } } } : s;
  });
}

export function ensureWorkspace(tabId: string, root: FileRef | null): void {
  if (useEditor.getState().workspaces[tabId]) return;
  useEditor.setState((s) => ({
    workspaces: { ...s.workspaces, [tabId]: emptyWorkspace(root) },
  }));
}

export function activeGroup(w: EditorWorkspace): EditorGroup {
  const g = w.groups.find((x) => x.id === w.activeGroup) ?? w.groups[0];
  if (!g) throw new Error('workspace without groups');
  return g;
}

/** The document shown in the active group of a workspace. */
export function activeDocId(tabId: string): string | null {
  const w = workspace(tabId);
  return w ? activeGroup(w).active : null;
}

/** Every document id shown in any group of any workspace (and the files open comparisons use). */
export function openDocIds(state = useEditor.getState()): Set<string> {
  const ids = new Set<string>();
  for (const w of Object.values(state.workspaces))
    for (const g of w.groups) for (const d of g.docs) ids.add(d);
  for (const id of [...ids]) {
    const diff = state.docs[id]?.diff;
    if (!diff) continue;
    ids.add(diff.modified);
    if (diff.original.kind === 'doc') ids.add(diff.original.docId);
  }
  return ids;
}

/**
 * Shows document `docId` in group `groupId` (default: the active group) of workspace `tabId`.
 * `preview` puts it in the group's preview slot, replacing the previous preview document.
 */
export function showDoc(tabId: string, docId: string, preview: boolean, groupId?: string): void {
  updateWorkspace(tabId, (w) => {
    const gid = groupId ?? w.activeGroup;
    return {
      ...w,
      activeGroup: gid,
      groups: w.groups.map((g) => {
        if (g.id !== gid) return g;
        if (g.docs.includes(docId)) {
          // Opening a previewed file for good (double-click, edit) pins it.
          return {
            ...g,
            active: docId,
            preview: g.preview === docId && !preview ? null : g.preview,
          };
        }
        let docs = [...g.docs];
        const at = g.active ? docs.indexOf(g.active) + 1 : docs.length;
        if (preview && g.preview && g.preview !== docId) {
          const i = docs.indexOf(g.preview);
          if (i >= 0) {
            docs[i] = docId;
            return { ...g, docs, active: docId, preview: docId };
          }
        }
        docs = [...docs.slice(0, at), docId, ...docs.slice(at)];
        return { ...g, docs, active: docId, preview: preview ? docId : g.preview };
      }),
    };
  });
}

/** Makes a preview document a normal one (it was edited or double-clicked). */
export function pinDoc(tabId: string, docId: string): void {
  updateWorkspace(tabId, (w) => ({
    ...w,
    groups: w.groups.map((g) => (g.preview === docId ? { ...g, preview: null } : g)),
  }));
}

/** Pins `docId` in every workspace where it is the preview (after an edit). */
export function pinEverywhere(docId: string): void {
  useEditor.setState((s) => {
    const changed = Object.values(s.workspaces).some((w) =>
      w.groups.some((g) => g.preview === docId),
    );
    if (!changed) return s;
    const workspaces = Object.fromEntries(
      Object.entries(s.workspaces).map(([id, w]) => {
        if (!w.groups.some((g) => g.preview === docId)) return [id, w];
        return [
          id,
          {
            ...w,
            groups: w.groups.map((g) => (g.preview === docId ? { ...g, preview: null } : g)),
          },
        ];
      }),
    );
    return { workspaces };
  });
}

/**
 * Removes `docId` from group `groupId`; the neighbouring document becomes active. A group left
 * empty is removed (unless it is the last one).
 */
export function removeFromGroup(tabId: string, groupId: string, docId: string): void {
  updateWorkspace(tabId, (w) => {
    let groups = w.groups.map((g) => {
      if (g.id !== groupId) return g;
      const i = g.docs.indexOf(docId);
      if (i < 0) return g;
      const docs = g.docs.filter((d) => d !== docId);
      const active = g.active === docId ? (docs[Math.min(i, docs.length - 1)] ?? null) : g.active;
      return { ...g, docs, active, preview: g.preview === docId ? null : g.preview };
    });
    let sizes = w.sizes;
    if (groups.length > 1) {
      const i = groups.findIndex((g) => g.id === groupId && g.docs.length === 0);
      if (i >= 0) {
        groups = groups.filter((_, j) => j !== i);
        sizes = normalize(sizes.filter((_, j) => j !== i));
      }
    }
    const activeGroupId = groups.some((g) => g.id === w.activeGroup)
      ? w.activeGroup
      : (groups[Math.max(0, groups.length - 1)]?.id ?? w.activeGroup);
    return { ...w, groups, sizes, activeGroup: activeGroupId };
  });
}

function normalize(sizes: number[]): number[] {
  const sum = sizes.reduce((a, b) => a + b, 0);
  return sum > 0 ? sizes.map((x) => x / sum) : sizes.map(() => 1 / sizes.length);
}

/**
 * Opens the active document of the active group in a new group to its right (or moves it, with
 * `move`). Returns the new group's id, or `null` when there are already `MAX_GROUPS`.
 */
export function splitGroup(tabId: string, move = false): string | null {
  const w = workspace(tabId);
  if (!w || w.groups.length >= MAX_GROUPS) return null;
  const from = activeGroup(w);
  const doc = from.active;
  const g = newGroup();
  if (doc) {
    g.docs = [doc];
    g.active = doc;
  }
  updateWorkspace(tabId, (x) => {
    const i = x.groups.findIndex((y) => y.id === from.id);
    const groups = [...x.groups.slice(0, i + 1), g, ...x.groups.slice(i + 1)];
    const sizes = normalize([...x.sizes.slice(0, i + 1), x.sizes[i] ?? 1, ...x.sizes.slice(i + 1)]);
    return { ...x, groups, sizes, activeGroup: g.id };
  });
  if (move && doc) removeFromGroup(tabId, from.id, doc);
  return g.id;
}

/** Moves (or copies) a document between groups, before document `beforeId` (or last). */
export function moveDoc(
  tabId: string,
  docId: string,
  fromGroup: string,
  toGroup: string,
  beforeId: string | null,
): void {
  updateWorkspace(tabId, (w) => ({
    ...w,
    activeGroup: toGroup,
    groups: w.groups.map((g) => {
      let docs = g.docs;
      if (g.id === fromGroup) docs = docs.filter((d) => d !== docId);
      if (g.id === toGroup) {
        docs = docs.filter((d) => d !== docId);
        const at = beforeId ? docs.indexOf(beforeId) : -1;
        docs = at >= 0 ? [...docs.slice(0, at), docId, ...docs.slice(at)] : [...docs, docId];
      }
      if (docs === g.docs) return g;
      const active = g.id === toGroup ? docId : g.active === docId ? (docs[0] ?? null) : g.active;
      return {
        ...g,
        docs,
        active,
        preview: g.preview === docId && g.id !== toGroup ? null : g.preview,
      };
    }),
  }));
  const w = workspace(tabId);
  const from = w?.groups.find((g) => g.id === fromGroup);
  if (w && from?.docs.length === 0 && w.groups.length > 1) {
    updateWorkspace(tabId, (x) => {
      const i = x.groups.findIndex((g) => g.id === fromGroup);
      return {
        ...x,
        groups: x.groups.filter((g) => g.id !== fromGroup),
        sizes: normalize(x.sizes.filter((_, j) => j !== i)),
      };
    });
  }
}

export function setSizes(tabId: string, sizes: number[]): void {
  updateWorkspace(tabId, (w) => ({ ...w, sizes: normalize(sizes) }));
}

export function focusGroup(tabId: string, groupId: string): void {
  updateWorkspace(tabId, (w) => (w.activeGroup === groupId ? w : { ...w, activeGroup: groupId }));
}

/** Shows `view` in the sidebar, or hides the sidebar if `view` is already showing. */
export function toggleSidebar(tabId: string, view?: SidebarView): void {
  updateWorkspace(tabId, (w) => {
    const next = view ?? (w.sidebar ? null : 'explorer');
    return { ...w, sidebar: w.sidebar === next ? null : next };
  });
}

export function setSidebar(tabId: string, view: SidebarView | null): void {
  updateWorkspace(tabId, (w) => ({ ...w, sidebar: view }));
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
    const workspaces = Object.fromEntries(
      Object.entries(s.workspaces).map(([id, w]) => [
        id,
        {
          ...w,
          groups: w.groups.map((g) => ({
            ...g,
            docs: [...new Set(g.docs.map(swap))],
            active: g.active === null ? null : swap(g.active),
            preview: g.preview === null ? null : swap(g.preview),
          })),
        },
      ]),
    );
    return { docs, workspaces };
  });
}

export function rememberRecent(ref: FileRef): void {
  useEditor.setState((s) => ({
    recent: [ref, ...s.recent.filter((r) => docKey(r) !== docKey(ref))].slice(0, MAX_RECENT),
  }));
}

/** Drops a workspace (its tab was closed). Documents nobody shows any more are returned. */
export function dropWorkspace(tabId: string): string[] {
  const before = openDocIds();
  useEditor.setState((s) => {
    const workspaces = without(s.workspaces, tabId);
    return { workspaces, quickOpen: s.quickOpen?.tabId === tabId ? null : s.quickOpen };
  });
  const after = openDocIds();
  return [...before].filter((d) => !after.has(d));
}

/** Forgets everything (on vault lock). */
export function resetEditor(): void {
  useEditor.setState({ docs: {}, workspaces: {}, recent: [], quickOpen: null, problemCount: 0 });
}

export { nextId as editorId };
