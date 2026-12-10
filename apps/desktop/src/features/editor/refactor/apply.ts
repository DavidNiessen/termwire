// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Applying a workspace edit of a language server to the files it names, in order, and undoing
 * it as a whole, as IntelliJ applies a refactoring:
 *
 * - A file open in the editor is changed there (one undo step in it); it saves as any change
 *   does (auto save, or when you save).
 * - A file that is not open is changed on disk: read, changed and written back in its encoding
 *   and line breaks, unless something else changed it in between. Many such files are changed
 *   at once (a rename of a much used name touches hundreds), and the language servers are told
 *   which files changed. Nothing else is done to them (no formatting or trimming on save).
 * - Files are created, renamed (an open file follows to its new name) and deleted on disk, in
 *   the order the edit gives; text edits between them are done together.
 *
 * Undoing puts every changed file back as it was, as long as it was not changed since, renames
 * files back and removes created ones. Deleted files cannot come back: an edit that deletes
 * files cannot be undone.
 */
import { commands, type FsSource } from '@/lib/ipc';
import type { FileRef } from '@/stores/app';

import { refreshFiles } from '../../files/actions';
import { followMove, modelOf, saveDoc, whenLoaded, writeText } from '../documents';
import { localPathOf } from '../fileUri';
import { notifyFilesChanged } from '../lsp/manager';
import type * as L from '../lsp/types';
import { monacoIfLoaded } from '../monaco/loader';
import { docKey, openDocIds, useEditor } from '../store';
import { applyTextEdits, fileSteps, type FileStep } from './edits';

const LOCAL: FsSource = { type: 'local' };

/** Most files that are not open read, changed and written at the same time. */
const PARALLEL_FILES = 16;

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

interface Change {
  before: string;
  after: string;
  saved: boolean;
}

/** Whether file `ref` has a document in the editor (shown, kept or still being read). */
function hasDoc(ref: FileRef): boolean {
  return Boolean(useEditor.getState().docs[docKey(ref)]);
}

/** The `file:` URI of local file `ref` (to tell servers it changed). */
function uriOfFile(ref: FileRef): string | null {
  return monacoIfLoaded()?.Uri.file(ref.path).toString() ?? null;
}

/**
 * Changes the text of file `ref`, which has a document, with `change` (given its model). Resolves
 * what it was before and after, and whether it was saved.
 */
async function changeDoc(
  ref: FileRef,
  change: (model: NonNullable<ReturnType<typeof modelOf>>) => void,
): Promise<Change> {
  const id = docKey(ref);
  if (!modelOf(id)) await whenLoaded(id);
  const model = modelOf(id);
  const doc = useEditor.getState().docs[id];
  if (!model || doc?.state === 'error') throw new Error(doc?.error ?? `cannot read ${ref.path}`);
  if (doc?.readOnly) throw new Error(`${ref.path} is read-only`);
  const before = model.getValue();
  change(model);
  const after = model.getValue();
  // Kept by a comparison or a closed tab only: saved like a file that is not open.
  if (!openDocIds().has(id) && !doc?.dirty && after !== before) {
    if (!(await saveDoc(id, { quiet: true }))) throw new Error(`cannot save ${ref.path}`);
    return { before, after, saved: true };
  }
  return { before, after, saved: false };
}

/**
 * Changes the text of file `ref`, which has no document, on disk with `change`: written back in
 * the encoding it was read in, and only if it was not changed on disk since it was read.
 */
async function changeOnDisk(ref: FileRef, change: (text: string) => string): Promise<Change> {
  const file = await commands.fsReadText(ref.source, ref.path, null);
  if (typeof file.text !== 'string')
    throw new Error(file.binary ? `${ref.path} is not a text file` : `${ref.path} is too large`);
  const before = file.text;
  const after = change(before);
  if (after === before) return { before, after, saved: false };
  await writeText(ref, after, file.encoding, { type: 'unchanged', version: file.version });
  return { before, after, saved: true };
}

/** What applying or undoing steps did so far. */
interface Run {
  done: Done[];
  /** URIs of files written on disk without the editor (servers are told). */
  written: string[];
}

function wrote(run: Run, ref: FileRef, change: Change): void {
  const uri = change.saved ? uriOfFile(ref) : null;
  if (uri) run.written.push(uri);
}

async function exists(ref: FileRef): Promise<boolean> {
  try {
    await commands.fsStat(ref.source, ref.path);
    return true;
  } catch {
    return false;
  }
}

async function doStep(step: FileStep, run: Run): Promise<number> {
  const { done } = run;
  if (step.kind === 'edit') {
    const ref = fileOfUri(step.uri);
    if (!ref) throw new Error(`not a file on this device: ${step.uri}`);
    const onDisk = !hasDoc(ref);
    const r = !onDisk
      ? await changeDoc(ref, (model) => {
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
        })
      : await changeOnDisk(ref, (text) => applyTextEdits(text, step.edits));
    if (onDisk) wrote(run, ref, r);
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

/** Runs `work` on each of `items`, at most `limit` at a time. */
async function eachLimited<T>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < items.length; i = next++) {
      const item = items[i];
      if (item !== undefined) await work(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** How far applying is: steps done of all. */
export type Progress = (done: number, total: number) => void;

/**
 * Applies `steps` in order: creating, renaming and deleting files one after another, the text
 * edits between them together (a file's own edits in order). Stops at the first that fails:
 * later steps are not done, edits already under way finish.
 */
export async function applySteps(steps: FileStep[], progress?: Progress): Promise<Applied> {
  const run: Run = { done: [], written: [] };
  const state = { edits: 0, finished: 0, error: null as string | null };
  const doOne = async (step: FileStep) => {
    if (state.error !== null) return;
    let edits: number;
    try {
      // Not `state.edits += await …`: that would add to the count from before the await.
      edits = await doStep(step, run);
    } catch (e) {
      state.error ??= e instanceof Error ? e.message : String(e);
      return;
    }
    state.edits += edits;
    progress?.(++state.finished, steps.length);
  };
  for (let i = 0; i < steps.length && state.error === null;) {
    const step = steps[i];
    if (!step) break;
    if (step.kind !== 'edit') {
      await doOne(step);
      i++;
      continue;
    }
    // The text edits up to the next file operation, by file.
    const byFile = new Map<string, FileStep[]>();
    for (; i < steps.length; i++) {
      const s = steps[i];
      if (s?.kind !== 'edit') break;
      byFile.set(s.uri, [...(byFile.get(s.uri) ?? []), s]);
    }
    await eachLimited([...byFile.values()], PARALLEL_FILES, async (list) => {
      for (const s of list) await doOne(s);
    });
  }
  notifyFilesChanged(run.written);
  const { done } = run;
  const { edits, error } = state;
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
  const run: Run = { done: [], written: [] };
  const undoText = async (d: Extract<Done, { kind: 'text' }>) => {
    try {
      const onDisk = !hasDoc(d.ref);
      const r = onDisk
        ? await changeOnDisk(d.ref, (text) => (text === d.after ? d.before : text))
        : await changeDoc(d.ref, (model) => {
            if (model.getValue() === d.after) setText(model, d.before);
          });
      if (onDisk) wrote(run, d.ref, r);
      // Changed since the rename: left as it is.
      if (r.before !== d.after) skipped.push(d.ref.path);
    } catch {
      skipped.push(d.ref.path);
    }
  };
  const steps = [...applied.done].reverse();
  for (let i = 0; i < steps.length;) {
    const d = steps[i];
    if (!d) break;
    if (d.kind === 'text') {
      // Text changes between file operations, together (as they were done).
      const texts: Extract<Done, { kind: 'text' }>[] = [];
      for (let s = steps[i]; s?.kind === 'text'; s = steps[++i]) texts.push(s);
      await eachLimited(texts, PARALLEL_FILES, undoText);
      continue;
    }
    i++;
    try {
      if (d.kind === 'create') {
        await commands.fsRemove(d.ref.source, d.ref.path, false);
      } else if (d.kind === 'rename') {
        await commands.fsRename(d.to.source, d.to.path, d.from.path);
        await followMove(d.to, d.from);
      }
    } catch {
      skipped.push(d.kind === 'rename' ? d.to.path : d.ref.path);
    }
  }
  notifyFilesChanged(run.written);
  if (applied.done.some((d) => d.kind !== 'text')) void refreshFiles(LOCAL);
  return skipped;
}
