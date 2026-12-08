// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Applying a workspace edit of a language server to the files it names, in order, and undoing
 * it as a whole, as IntelliJ applies a refactoring:
 *
 * - A file open in the editor is changed there (one undo step in it); it saves as any change
 *   does (auto save, or when you save).
 * - A file that is not open is read, changed and saved right away, through a document of its
 *   own that the language server sees opened, changed, saved and closed (so it knows the new
 *   text), and that goes away again.
 * - Files are created, renamed (an open file follows to its new name) and deleted on disk.
 *
 * Undoing puts every changed file back as it was, as long as it was not changed since, renames
 * files back and removes created ones. Deleted files cannot come back: an edit that deletes
 * files cannot be undone.
 */
import { commands, type FsSource } from '@/lib/ipc';
import type { FileRef } from '@/stores/app';

import { refreshFiles } from '../../files/actions';
import { collect, ensureDoc, followMove, modelOf, saveDoc, whenLoaded } from '../documents';
import { localPathOf } from '../fileUri';
import type * as L from '../lsp/types';
import { monacoIfLoaded } from '../monaco/loader';
import { docKey, openDocIds, useEditor } from '../store';
import { fileSteps, type FileStep } from './edits';

const LOCAL: FsSource = { type: 'local' };

/** One step that was done, with what undoing it needs. */
type Done =
  | { kind: 'text'; ref: FileRef; before: string; after: string; saved: boolean }
  | { kind: 'create'; ref: FileRef }
  | { kind: 'rename'; from: FileRef; to: FileRef }
  | { kind: 'delete'; ref: FileRef };

/** What applying an edit did. */
export interface Applied {
  done: Done[];
  /** Files changed, created, renamed or deleted. */
  files: number;
  /** Text edits made. */
  edits: number;
  /** Whether it can be undone (it deleted no file). */
  undoable: boolean;
  /** Why it stopped before the end, if it did. */
  error: string | null;
}

/** The local file of a `file:` URI. */
export function fileOfUri(uri: string): FileRef | null {
  const m = monacoIfLoaded();
  if (!m) return null;
  const u = m.Uri.parse(uri);
  return u.scheme === 'file' ? { source: LOCAL, path: localPathOf(u) } : null;
}

/** Replaces the whole text of `model` (one undo step). */
function setText(model: ReturnType<typeof modelOf>, text: string): void {
  if (!model || model.getValue() === text) return;
  model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null);
}

/**
 * Changes the text of file `ref` with `change` (given its model): in its open document, or in a
 * document of its own that is saved (if it changed) and closed again. Resolves what it was before
 * and after, and whether it was saved.
 */
async function changeFile(
  ref: FileRef,
  change: (model: NonNullable<ReturnType<typeof modelOf>>) => void,
): Promise<{ before: string; after: string; saved: boolean }> {
  const existing = docKey(ref);
  const open = modelOf(existing);
  if (open) {
    const doc = useEditor.getState().docs[existing];
    const shown = openDocIds().has(existing);
    const before = open.getValue();
    change(open);
    const after = open.getValue();
    // Kept by a comparison or a closed tab only: saved like a file that is not open.
    if (!shown && !doc?.dirty && after !== before) {
      if (!(await saveDoc(existing, { quiet: true }))) throw new Error(`cannot save ${ref.path}`);
      return { before, after, saved: true };
    }
    return { before, after, saved: false };
  }
  const id = ensureDoc(ref, 'text');
  try {
    await whenLoaded(id);
    const model = modelOf(id);
    const doc = useEditor.getState().docs[id];
    if (!model || doc?.state === 'error') throw new Error(doc?.error ?? `cannot read ${ref.path}`);
    if (doc?.readOnly) throw new Error(`${ref.path} is read-only`);
    const before = model.getValue();
    change(model);
    const after = model.getValue();
    if (after === before) return { before, after, saved: false };
    if (!(await saveDoc(id, { quiet: true }))) throw new Error(`cannot save ${ref.path}`);
    return { before, after, saved: true };
  } finally {
    collect([id]);
  }
}

async function exists(ref: FileRef): Promise<boolean> {
  try {
    await commands.fsStat(ref.source, ref.path);
    return true;
  } catch {
    return false;
  }
}

async function doStep(step: FileStep, done: Done[]): Promise<number> {
  if (step.kind === 'edit') {
    const ref = fileOfUri(step.uri);
    if (!ref) throw new Error(`not a file on this device: ${step.uri}`);
    const r = await changeFile(ref, (model) => {
      model.pushEditOperations(
        [],
        step.edits.map((e) => ({
          range: {
            startLineNumber: e.range.start.line + 1,
            startColumn: e.range.start.character + 1,
            endLineNumber: e.range.end.line + 1,
            endColumn: e.range.end.character + 1,
          },
          text: e.newText,
        })),
        () => null,
      );
    });
    done.push({ kind: 'text', ref, ...r });
    return step.edits.length;
  }
  if (step.kind === 'create') {
    const ref = fileOfUri(step.uri);
    if (!ref) throw new Error(`not a file on this device: ${step.uri}`);
    const there = await exists(ref);
    if (there && (step.options?.ignoreIfExists ?? !step.options?.overwrite)) return 0;
    await commands.fsWriteText({
      source: ref.source,
      path: ref.path,
      text: '',
      encoding: 'utf8',
      mode: there ? { type: 'overwrite' } : { type: 'new' },
      staged: null,
    });
    done.push({ kind: 'create', ref });
    return 0;
  }
  if (step.kind === 'rename') {
    const from = fileOfUri(step.oldUri);
    const to = fileOfUri(step.newUri);
    if (!from || !to) throw new Error(`not a file on this device: ${step.oldUri}`);
    if (await exists(to)) {
      if (step.options?.ignoreIfExists) return 0;
      if (!step.options?.overwrite) throw new Error(`${to.path} already exists`);
      await commands.fsRemove(to.source, to.path, false);
    }
    await commands.fsRename(from.source, from.path, to.path);
    await followMove(from, to);
    done.push({ kind: 'rename', from, to });
    return 0;
  }
  const ref = fileOfUri(step.uri);
  if (!ref) throw new Error(`not a file on this device: ${step.uri}`);
  if (!(await exists(ref))) {
    if (step.options?.ignoreIfNotExists) return 0;
    throw new Error(`${ref.path} does not exist`);
  }
  await commands.fsRemove(ref.source, ref.path, step.options?.recursive ?? false);
  done.push({ kind: 'delete', ref });
  return 0;
}

/** Applies workspace edit `edit` (see the module's description). */
export async function applyWorkspaceEdit(edit: L.WorkspaceEdit): Promise<Applied> {
  return applySteps(fileSteps(edit));
}

/** Applies `steps` in order; stops at the first that fails (the rest are not done). */
export async function applySteps(steps: FileStep[]): Promise<Applied> {
  const done: Done[] = [];
  let edits = 0;
  let error: string | null = null;
  for (const step of steps) {
    try {
      edits += await doStep(step, done);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      break;
    }
  }
  if (done.some((d) => d.kind !== 'text')) void refreshFiles(LOCAL);
  const files = new Set(done.map((d) => (d.kind === 'rename' ? d.to.path : d.ref.path)));
  return {
    done,
    files: files.size,
    edits,
    undoable: !done.some((d) => d.kind === 'delete'),
    error,
  };
}

/**
 * Undoes what `applied` did, last step first. Resolves the files that were changed since and
 * were left as they are.
 */
export async function undoApplied(applied: Applied): Promise<string[]> {
  const skipped: string[] = [];
  for (const d of [...applied.done].reverse()) {
    try {
      if (d.kind === 'text') {
        const r = await changeFile(d.ref, (model) => {
          if (model.getValue() === d.after) setText(model, d.before);
        });
        // Changed since the rename: left as it is.
        if (r.before !== d.after) skipped.push(d.ref.path);
      } else if (d.kind === 'create') {
        await commands.fsRemove(d.ref.source, d.ref.path, false);
      } else if (d.kind === 'rename') {
        await commands.fsRename(d.to.source, d.to.path, d.from.path);
        await followMove(d.to, d.from);
      }
    } catch {
      skipped.push(d.kind === 'rename' ? d.to.path : d.ref.path);
    }
  }
  if (applied.done.some((d) => d.kind !== 'text')) void refreshFiles(LOCAL);
  return skipped;
}
