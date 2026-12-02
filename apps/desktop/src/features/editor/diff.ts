// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Comparisons in the editor: a document against the file as it is on disk (after a conflict),
 * against the clipboard or another file, or two files against each other (`tw diff`,
 * "Compare" in the explorer). A comparison is a
 * document of its own (viewer `diff`); the modified side stays editable.
 */
import { readText } from '@tauri-apps/plugin-clipboard-manager';
import { toast } from 'sonner';

import { commands, errorMessage, isTauri } from '@/lib/ipc';
import i18n from '@/lib/i18n';
import { useApp, type FileRef } from '@/stores/app';

import { collect, ensureDoc } from './documents';
import { fileName } from './fileTypes';
import { activeEditorTab, openEditorTab, parentPath } from './open';
import { pickFile } from './pickers';
import {
  addDoc,
  docKey,
  ensureWorkspace,
  showDoc,
  updateDoc,
  useEditor,
  type DiffSide,
} from './store';

function addDiff(id: string, name: string, original: DiffSide, modified: string): void {
  const existing = useEditor.getState().docs[id];
  if (existing) {
    updateDoc(id, { diff: { original, modified }, name });
    return;
  }
  addDoc({
    id,
    ref: null,
    name,
    viewer: 'diff',
    diff: { original, modified },
    language: 'plaintext',
    state: 'ready',
    error: null,
    dirty: false,
    saving: false,
    version: null,
    encoding: 'utf8',
    eol: 'LF',
    readOnly: false,
    binary: false,
    tooLarge: false,
    size: null,
    changedOnDisk: false,
    deleted: false,
    reveal: null,
  });
}

function targetTab(): string {
  const tab = activeEditorTab();
  if (tab) return tab.id;
  return openEditorTab(null, i18n.t('editor.compare'));
}

/** Compares document `docId` (unsaved changes) with its file on disk. */
export async function openDiffWithDisk(docId: string): Promise<void> {
  const doc = useEditor.getState().docs[docId];
  if (!doc?.ref) return;
  try {
    const file = await commands.fsReadText(doc.ref.source, doc.ref.path, null);
    if (file.text === null) {
      toast.error(i18n.t('editor.notText'));
      return;
    }
    const id = `diff:disk\n${docId}`;
    addDiff(
      id,
      i18n.t('editor.diffWithDisk', { name: doc.name }),
      { kind: 'text', text: file.text, label: i18n.t('editor.onDisk'), language: doc.language },
      docId,
    );
    const tabId = targetTab();
    ensureWorkspace(tabId, null);
    showDoc(tabId, id, false);
    useApp.getState().activate(tabId);
  } catch (e) {
    toast.error(errorMessage(e));
  }
}

/** Compares document `docId` (left: the clipboard's text, right: the document). */
export async function openDiffWithClipboard(docId: string, tabId?: string): Promise<void> {
  const doc = useEditor.getState().docs[docId];
  if (!doc) return;
  let text: string;
  try {
    text = isTauri() ? await readText() : await navigator.clipboard.readText();
  } catch {
    text = '';
  }
  if (!text) {
    toast.info(i18n.t('editor.clipboardEmpty'));
    return;
  }
  const id = `diff:clipboard\n${docId}`;
  addDiff(
    id,
    i18n.t('editor.diffWithClipboard', { name: doc.name }),
    { kind: 'text', text, label: i18n.t('editor.clipboard'), language: doc.language },
    docId,
  );
  const target = tabId ?? targetTab();
  ensureWorkspace(target, null);
  showDoc(target, id, false);
  useApp.getState().activate(target);
}

/** Asks for another file and compares it (left) with document `docId` (right). */
export async function compareWithFile(docId: string, tabId?: string): Promise<void> {
  const doc = useEditor.getState().docs[docId];
  if (!doc?.ref) return;
  const path = await pickFile(doc.ref.source, parentPath(doc.ref.path));
  if (!path) return;
  openDiff({ source: doc.ref.source, path }, doc.ref, tabId);
}

/** Compares two files (left: `a`, right: `b`). */
export function openDiff(a: FileRef, b: FileRef, tabId?: string): void {
  const left = ensureDoc(a, 'text');
  const right = ensureDoc(b, 'text');
  const id = `diff:${docKey(a)}\n${docKey(b)}`;
  addDiff(id, `${fileName(a.path)} ↔ ${fileName(b.path)}`, { kind: 'doc', docId: left }, right);
  const target = tabId ?? targetTab();
  ensureWorkspace(target, null);
  showDoc(target, id, false);
  useApp.getState().activate(target);
}

/**
 * Shows comparison `id` (named `name`) of `original` with document `modified` (git changes).
 * A document the comparison showed before on its right side is let go.
 */
export function showDiff(
  id: string,
  name: string,
  original: DiffSide,
  modified: string,
  tabId?: string,
): void {
  const before = useEditor.getState().docs[id]?.diff?.modified;
  addDiff(id, name, original, modified);
  const target = tabId ?? targetTab();
  ensureWorkspace(target, null);
  showDoc(target, id, false);
  useApp.getState().activate(target);
  if (before && before !== modified) collect([before]);
}
