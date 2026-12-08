// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Find Usages and Rename, as in IntelliJ, through the file's language server:
 *
 * - **Find Usages** lists every place that refers to the symbol at the cursor in the project
 *   explorer's Usages view, grouped by file with each line shown, its declaration apart.
 * - **Rename** asks for the new name, then renames the symbol everywhere at once (files that
 *   are not open included, and files the server renames with it), with an Undo, or first shows
 *   every change in the Usages view, where changes can be left out before it is done.
 *
 * Without a language server for the file, the editor's own features do what they can (the
 * references peek, rename within what it knows).
 */
import type { editor } from 'monaco-editor';
import { toast } from 'sonner';
import { create } from 'zustand';

import { askTextOr } from '@/components/ask';
import { commands, errorMessage } from '@/lib/ipc';
import i18n from '@/lib/i18n';
import type { FileRef } from '@/stores/app';

import { useExplorer } from '../../explorer/store';
import { relativeTo } from '../../explorer/relative';
import { parentDir } from '../../sftp/paths';
import { docOfUri, modelOf } from '../documents';
import { fileName } from '../fileTypes';
import { clientFor } from '../lsp/manager';
import type * as L from '../lsp/types';
import { monacoIfLoaded } from '../monaco/loader';
import { docKey } from '../store';
import { applySteps, fileOfUri, undoApplied, type Applied } from './apply';
import { fileSteps, linePreview, lineStarts, type FileStep, type LinePreview } from './edits';

/** Most files and places shown (a symbol used everywhere is cut off there). */
const MAX_FILES = 500;
const MAX_ITEMS = 5_000;

/** A place in a file: a usage, or a change of a rename. */
export interface UsageItem {
  /** Unique in its view (a rename's changes are left out by it). */
  key: string;
  ref: FileRef;
  range: L.Range;
  preview: LinePreview;
  /** What a rename puts there. */
  newText?: string;
}

export interface UsageGroup {
  ref: FileRef;
  name: string;
  /** Its folder, relative to the project. */
  dir: string;
  items: UsageItem[];
}

export type UsagesResult =
  | {
      kind: 'usages';
      symbol: string;
      declarations: UsageItem[];
      groups: UsageGroup[];
      count: number;
      /** Some were left out (too many). */
      cut: boolean;
      /** Where it was asked (to search again). */
      at: { ref: FileRef; line: number; column: number };
    }
  | {
      kind: 'rename';
      symbol: string;
      newName: string;
      groups: UsageGroup[];
      /** Files created, renamed and deleted with it (always done). */
      files: FileStep[];
      steps: FileStep[];
      count: number;
    };

interface UsagesState {
  result: UsagesResult | null;
  /** What is being looked for (the symbol), while a search runs. */
  busy: string | null;
  /** The changes of a rename left out (their keys). */
  excluded: string[];
  /** The editor pane files open beside. */
  near: string | null;
}

export const useUsages = create<UsagesState>()(() => ({
  result: null,
  busy: null,
  excluded: [],
  near: null,
}));

let generation = 0;

/** Closes the view's result (a rename preview is cancelled). */
export function clearUsages(): void {
  generation++;
  useUsages.setState({ result: null, busy: null, excluded: [] });
}

/** Leaves change `key` of a rename out, or takes it back in. */
export function toggleExcluded(keys: string[], excluded: boolean): void {
  useUsages.setState((s) => {
    const set = new Set(s.excluded);
    for (const k of keys) {
      if (excluded) set.add(k);
      else set.delete(k);
    }
    return { excluded: [...set] };
  });
}

/** The text of file `ref`: its open document's, or as it is on disk. */
async function textOf(ref: FileRef): Promise<string | null> {
  const model = modelOf(docKey(ref));
  if (model) return model.getValue();
  try {
    return (await commands.fsReadText(ref.source, ref.path, null)).text;
  } catch {
    return null;
  }
}

/** Places grouped by file, with their lines read; files sorted by path, places by position. */
async function group(
  places: { uri: string; range: L.Range; key: string; newText?: string }[],
  root: string | null,
): Promise<{ groups: UsageGroup[]; items: Map<string, UsageItem>; cut: boolean }> {
  const byUri = new Map<string, typeof places>();
  for (const p of places) byUri.set(p.uri, [...(byUri.get(p.uri) ?? []), p]);
  const cut = byUri.size > MAX_FILES || places.length > MAX_ITEMS;
  const uris = [...byUri.keys()].slice(0, MAX_FILES);
  const items = new Map<string, UsageItem>();
  let left = MAX_ITEMS;
  const groups = await Promise.all(
    uris.map(async (uri): Promise<UsageGroup | null> => {
      const ref = fileOfUri(uri);
      if (!ref) return null;
      const text = (await textOf(ref)) ?? '';
      const starts = lineStarts(text);
      const list = (byUri.get(uri) ?? [])
        .sort(
          (a, b) =>
            a.range.start.line - b.range.start.line ||
            a.range.start.character - b.range.start.character,
        )
        .slice(0, Math.max(0, left));
      left -= list.length;
      const its = list.map((p) => {
        const item: UsageItem = {
          key: p.key,
          ref,
          range: p.range,
          preview: linePreview(text, starts, p.range),
          ...(p.newText !== undefined ? { newText: p.newText } : {}),
        };
        items.set(p.key, item);
        return item;
      });
      const dir = parentDir(ref.path) ?? '';
      return {
        ref,
        name: fileName(ref.path),
        dir: root ? relativeTo(root, dir).replace(/^\.$/, '') : dir,
        items: its,
      };
    }),
  );
  return {
    groups: groups
      .filter((g): g is UsageGroup => g !== null && g.items.length > 0)
      .sort((a, b) => `${a.dir}/${a.name}`.localeCompare(`${b.dir}/${b.name}`)),
    items,
    cut,
  };
}

function wordAt(model: editor.ITextModel, pos: { lineNumber: number; column: number }): string {
  return model.getWordAtPosition(pos)?.word ?? '';
}

function showView(near: string | null): void {
  useUsages.setState({ near });
  useExplorer.getState().show('usages');
}

const sameRange = (a: L.Range, b: L.Range) =>
  a.start.line === b.start.line &&
  a.start.character === b.start.character &&
  a.end.line === b.end.line &&
  a.end.character === b.end.character;

/**
 * Finds the usages of the symbol at the cursor of `ed` and shows them in the Usages view
 * (files open beside pane `near`).
 */
export async function findUsages(ed: editor.ICodeEditor, near: string | null): Promise<void> {
  const model = ed.getModel();
  const pos = ed.getPosition();
  if (!model || !pos) return;
  const client = clientFor(model);
  if (!client?.caps.referencesProvider) {
    // The editor's own (a built-in language), in a peek.
    ed.trigger('termwire', 'editor.action.referenceSearch.trigger', null);
    return;
  }
  const docId = docOfUri(model.uri);
  const ref = fileOfUri(model.uri.toString());
  const symbol = wordAt(model, pos);
  if (!symbol || !ref || !docId) {
    toast.info(i18n.t('refactor.noSymbol'));
    return;
  }
  await searchUsages(ref, pos.lineNumber, pos.column, symbol, near);
}

/** Runs a usages search at a spot of file `ref` (open in the editor). */
async function searchUsages(
  ref: FileRef,
  line: number,
  column: number,
  symbol: string,
  near: string | null,
): Promise<void> {
  const model = modelOf(docKey(ref));
  const client = model ? clientFor(model) : null;
  if (!model || !client) return;
  const run = ++generation;
  useUsages.setState({ busy: symbol, excluded: [] });
  showView(near);
  try {
    const pos = { lineNumber: line, column };
    const [refs, defs] = await Promise.all([
      client.references(model, pos, true),
      client.definitions(model, pos).catch(() => [] as L.Location[]),
    ]);
    if (run !== generation) return;
    const isDeclaration = (l: L.Location) =>
      defs.some((d) => d.uri === l.uri && sameRange(d.range, l.range));
    // A server may leave the declaration out, or list a place twice.
    const seen = new Set<string>();
    const places = [
      ...refs,
      ...defs.filter((d) => !refs.some((r) => r.uri === d.uri && sameRange(r.range, d.range))),
    ]
      .map((l) => ({
        uri: l.uri,
        range: l.range,
        key: `${l.uri}:${String(l.range.start.line)}:${String(l.range.start.character)}`,
        declaration: isDeclaration(l),
      }))
      .filter((p) => !seen.has(p.key) && Boolean(seen.add(p.key)));
    const { groups, items, cut } = await group(
      places.filter((p) => !p.declaration),
      client.root,
    );
    const decl = await group(
      places.filter((p) => p.declaration),
      client.root,
    );
    if (run !== generation) return;
    useUsages.setState({
      busy: null,
      result: {
        kind: 'usages',
        symbol,
        declarations: [...decl.items.values()],
        groups,
        count: items.size,
        cut,
        at: { ref, line, column },
      },
    });
  } catch (e) {
    if (run !== generation) return;
    useUsages.setState({ busy: null });
    toast.error(errorMessage(e));
  }
}

/** Searches the usages shown again (after edits). */
export function searchAgain(): void {
  const { result, near } = useUsages.getState();
  if (result?.kind !== 'usages') return;
  void searchUsages(result.at.ref, result.at.line, result.at.column, result.symbol, near);
}

/** Labels of the counts of a rename or a search ("12 usages in 3 files"). */
export function countLabel(kind: 'usages' | 'changes', count: number, files: number): string {
  return i18n.t('refactor.countIn', {
    what: i18n.t(kind === 'usages' ? 'refactor.usageCount' : 'refactor.changeCount', { count }),
    files: i18n.t('refactor.fileCount', { count: files }),
  });
}

/**
 * Renames the symbol at the cursor of `ed`: asks for the new name, then renames it everywhere
 * or shows the changes first ("Preview").
 */
export async function renameSymbol(ed: editor.ICodeEditor, near: string | null): Promise<void> {
  const model = ed.getModel();
  const pos = ed.getPosition();
  const m = monacoIfLoaded();
  if (!model || !pos || (m && ed.getOption(m.editor.EditorOption.readOnly))) return;
  const client = clientFor(model);
  if (!client?.caps.renameProvider) {
    ed.trigger('termwire', 'editor.action.rename', null);
    return;
  }
  let symbol = wordAt(model, pos);
  try {
    const prepared = await client.prepareRename(model, pos);
    if (prepared === null) {
      toast.info(i18n.t('refactor.cannotRename'));
      return;
    }
    if (prepared?.name) symbol = prepared.name;
  } catch (e) {
    toast.info(errorMessage(e) || i18n.t('refactor.cannotRename'));
    return;
  }
  if (!symbol) {
    toast.info(i18n.t('refactor.noSymbol'));
    return;
  }
  const answer = await askTextOr({
    title: i18n.t('refactor.renameTitle', { name: symbol }),
    label: i18n.t('refactor.newName'),
    initial: symbol,
    confirm: i18n.t('refactor.refactor'),
    alternative: i18n.t('refactor.preview'),
  });
  const newName = answer?.value.trim();
  if (!answer || !newName || newName === symbol) return;
  let edit: L.WorkspaceEdit | null;
  try {
    edit = await client.rename(model, pos, newName);
  } catch (e) {
    toast.error(i18n.t('refactor.renameFailed', { error: errorMessage(e) }));
    return;
  }
  const steps = edit ? fileSteps(edit) : [];
  if (steps.length === 0) {
    toast.info(i18n.t('refactor.nothingToRename'));
    return;
  }
  if (answer.alternative) {
    await previewRename(symbol, newName, steps, client.root, near);
    return;
  }
  await runRename(symbol, newName, steps);
}

async function previewRename(
  symbol: string,
  newName: string,
  steps: FileStep[],
  root: string | null,
  near: string | null,
): Promise<void> {
  const run = ++generation;
  useUsages.setState({ busy: symbol, excluded: [] });
  showView(near);
  const places = steps.flatMap((s, i) =>
    s.kind === 'edit'
      ? s.edits.map((e, j) => ({
          uri: s.uri,
          range: e.range,
          newText: e.newText,
          key: `${String(i)}:${String(j)}`,
        }))
      : [],
  );
  const { groups, items } = await group(places, root);
  if (run !== generation) return;
  useUsages.setState({
    busy: null,
    result: {
      kind: 'rename',
      symbol,
      newName,
      groups,
      files: steps.filter((s) => s.kind !== 'edit'),
      steps,
      count: items.size,
    },
  });
}

/** Does the rename shown in the Usages view (without the changes left out). */
export async function doPreviewedRename(): Promise<void> {
  const { result, excluded } = useUsages.getState();
  if (result?.kind !== 'rename') return;
  const out = new Set(excluded);
  const steps = result.steps.flatMap((s, i): FileStep[] => {
    if (s.kind !== 'edit') return [s];
    const edits = s.edits.filter((_, j) => !out.has(`${String(i)}:${String(j)}`));
    return edits.length > 0 ? [{ ...s, edits }] : [];
  });
  clearUsages();
  await runRename(result.symbol, result.newName, steps);
}

async function runRename(symbol: string, newName: string, steps: FileStep[]): Promise<void> {
  const applied = await applySteps(steps);
  const what = i18n.t('refactor.renamed', { from: symbol, to: newName });
  const description = countLabel('changes', applied.edits, applied.files);
  const undo = applied.undoable
    ? { label: i18n.t('refactor.undo'), onClick: () => void undoRename(applied) }
    : undefined;
  if (applied.error) {
    toast.error(i18n.t('refactor.renameStopped', { error: applied.error }), {
      description,
      ...(undo && applied.done.length > 0 ? { action: undo } : {}),
      duration: 15_000,
    });
    return;
  }
  toast.success(what, { description, ...(undo ? { action: undo } : {}), duration: 10_000 });
}

async function undoRename(applied: Applied): Promise<void> {
  const skipped = await undoApplied(applied);
  if (skipped.length === 0) toast.success(i18n.t('refactor.undone'));
  else
    toast.warning(i18n.t('refactor.undoneExcept', { count: skipped.length }), {
      description: skipped.map((p) => fileName(p)).join(', '),
    });
}
