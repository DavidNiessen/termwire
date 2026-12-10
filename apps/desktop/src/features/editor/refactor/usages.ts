// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Find Usages and Rename, as in IntelliJ, through the file's language server:
 *
 * - **Find Usages** lists every place that refers to the symbol at the cursor in the project
 *   explorer's Usages view, grouped by file with each line shown, its declaration apart. Usages
 *   show up as the server finds them (servers that stream results send the first ones at once).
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
import { errorMessage } from '@/lib/ipc';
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
import { fileSteps, type FileStep, type LinePreview } from './edits';
import { previewPlaces } from './previews';

/** Most files and places shown (a symbol used everywhere is cut off there). */
const MAX_FILES = 500;
const MAX_ITEMS = 5_000;

/** How often the Usages view shows what a search found so far (ms). */
const STREAM_MS = 150;

/** How long a rename waits for the server before it says it is working on it (ms). */
const RENAME_NOTICE_MS = 400;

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
/** Stops the server's search of the run going on (a new one or clearing replaces it). */
let searching: AbortController | null = null;

function newRun(): number {
  searching?.abort();
  searching = null;
  return ++generation;
}

/** Closes the view's result (a rename preview is cancelled). */
export function clearUsages(): void {
  newRun();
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

interface Placed {
  uri: string;
  range: L.Range;
  key: string;
  newText?: string;
}

/** Previews already read in a search, by place key (a streaming search shows places again). */
type Previews = Map<string, LinePreview | null>;

/**
 * Places grouped by file, with their lines read (all files in one read, only the lines needed;
 * those in `cache` are not read again); files sorted by path, places by position.
 */
async function group(
  places: Placed[],
  root: string | null,
  cache: Previews = new Map(),
): Promise<{ groups: UsageGroup[]; items: Map<string, UsageItem>; cut: boolean }> {
  const byUri = new Map<string, { ref: FileRef; list: Placed[] }>();
  for (const p of places) {
    const entry = byUri.get(p.uri);
    if (entry) entry.list.push(p);
    else {
      const ref = fileOfUri(p.uri);
      if (ref) byUri.set(p.uri, { ref, list: [p] });
    }
  }
  const cut = byUri.size > MAX_FILES || places.length > MAX_ITEMS;
  let left = MAX_ITEMS;
  const kept = [...byUri.values()].slice(0, MAX_FILES).map(({ ref, list }) => {
    const sorted = list
      .sort(
        (a, b) =>
          a.range.start.line - b.range.start.line ||
          a.range.start.character - b.range.start.character,
      )
      .slice(0, Math.max(0, left));
    left -= sorted.length;
    return { ref, list: sorted };
  });
  const unread = kept.flatMap((g) => g.list).filter((p) => !cache.has(p.key));
  const read = await previewPlaces(unread);
  unread.forEach((p, i) => cache.set(p.key, read[i] ?? null));
  const items = new Map<string, UsageItem>();
  const groups = kept.map(({ ref, list }): UsageGroup => {
    const its = list.map((p) => {
      const item: UsageItem = {
        key: p.key,
        ref,
        range: p.range,
        // A line that cannot be read (the file is gone) still shows where.
        preview: cache.get(p.key) ?? {
          line: p.range.start.line + 1,
          column: p.range.start.character + 1,
          before: '',
          match: '',
          after: '',
        },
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
  });
  return {
    groups: groups
      .filter((g) => g.items.length > 0)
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
  const run = newRun();
  useUsages.setState({ busy: symbol, excluded: [] });
  showView(near);
  const pos = { lineNumber: line, column };
  // A search replaced by another (or the view cleared) stops asking the server.
  const stop = new AbortController();
  searching = stop;
  const stale = () => run !== generation;
  const found: L.Location[] = [];
  const cache: Previews = new Map();
  let showing = Promise.resolve();
  // Changed by callbacks: in an object, so checks of them are not narrowed away.
  const stream = { timer: null as ReturnType<typeof setTimeout> | null, finished: false };
  const defsAsked = client.definitions(model, pos).catch(() => [] as L.Location[]);
  /** Shows what was found so far (`final`: all of it, the search is over). */
  const show = async (final: boolean) => {
    const defs = await defsAsked;
    if (stale()) return;
    const isDeclaration = (l: L.Location) =>
      defs.some((d) => d.uri === l.uri && sameRange(d.range, l.range));
    const refs = found.slice();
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
      cache,
    );
    const decl = await group(
      places.filter((p) => p.declaration),
      client.root,
      cache,
    );
    if (stale()) return;
    // While searching, the last result stays until there is something new to show.
    if (!final && items.size === 0 && decl.items.size === 0) return;
    useUsages.setState({
      busy: final ? null : symbol,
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
  };
  const later = () => {
    if (stream.timer || stream.finished) return;
    stream.timer = setTimeout(() => {
      stream.timer = null;
      showing = showing.then(() => show(false));
    }, STREAM_MS);
  };
  try {
    const rest = await client.references(
      model,
      pos,
      true,
      (batch) => {
        found.push(...batch);
        later();
      },
      stop.signal,
    );
    found.push(...rest);
    stream.finished = true;
    if (stream.timer) clearTimeout(stream.timer);
    await showing;
    await show(true);
  } catch (e) {
    stream.finished = true;
    if (stream.timer) clearTimeout(stream.timer);
    if (stale()) return;
    useUsages.setState({ busy: null });
    toast.error(errorMessage(e));
  } finally {
    if (searching === stop) searching = null;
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
  // The server searches the whole project (seconds, in a large one minutes): after a moment a
  // toast says so, and the rename can be cancelled there.
  const stop = new AbortController();
  const toastId = `rename-${crypto.randomUUID()}`;
  const notice = { shown: false };
  const noticeTimer = setTimeout(() => {
    notice.shown = true;
    toast.loading(i18n.t('refactor.renaming', { name: symbol }), {
      id: toastId,
      duration: Infinity,
      action: { label: i18n.t('common.cancel'), onClick: () => stop.abort() },
    });
  }, RENAME_NOTICE_MS);
  let edit: L.WorkspaceEdit | null;
  try {
    edit = await client.rename(model, pos, newName, stop.signal);
  } catch (e) {
    if (stop.signal.aborted) {
      toast.dismiss(toastId);
      return;
    }
    toast.error(i18n.t('refactor.renameFailed', { error: errorMessage(e) }), {
      ...(notice.shown ? { id: toastId, duration: undefined, action: undefined } : {}),
    });
    return;
  } finally {
    clearTimeout(noticeTimer);
  }
  const steps = edit ? fileSteps(edit) : [];
  if (steps.length === 0) {
    toast.info(i18n.t('refactor.nothingToRename'), {
      ...(notice.shown ? { id: toastId, duration: undefined, action: undefined } : {}),
    });
    return;
  }
  if (answer.alternative) {
    if (notice.shown) toast.dismiss(toastId);
    await previewRename(symbol, newName, steps, client.root, near);
    return;
  }
  await runRename(symbol, newName, steps, notice.shown ? toastId : null);
}

async function previewRename(
  symbol: string,
  newName: string,
  steps: FileStep[],
  root: string | null,
  near: string | null,
): Promise<void> {
  const run = newRun();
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
  await runRename(result.symbol, result.newName, steps, null);
}

/** Steps from which applying a rename shows how far it is. */
const PROGRESS_FROM = 20;

/**
 * Applies the steps of a rename of `symbol` to `newName`; its toast (`toastId`, when one shows
 * already) says how far it is, then how it went, with an Undo.
 */
async function runRename(
  symbol: string,
  newName: string,
  steps: FileStep[],
  toastId: string | null,
): Promise<void> {
  const id = toastId ?? `rename-${crypto.randomUUID()}`;
  let shown = toastId !== null;
  const applied = await applySteps(steps, (done, total) => {
    if (total < PROGRESS_FROM) return;
    shown = true;
    toast.loading(i18n.t('refactor.renamingFiles', { name: symbol, done, total }), {
      id,
      duration: Infinity,
      action: undefined,
    });
  });
  const what = i18n.t('refactor.renamed', { from: symbol, to: newName });
  const description = countLabel('changes', applied.edits, applied.files);
  const undo = applied.undoable
    ? { label: i18n.t('refactor.undo'), onClick: () => void undoRename(applied) }
    : undefined;
  const same = shown ? { id } : {};
  if (applied.error) {
    toast.error(i18n.t('refactor.renameStopped', { error: applied.error }), {
      ...same,
      description,
      action: undo && applied.done.length > 0 ? undo : undefined,
      duration: 15_000,
    });
    return;
  }
  toast.success(what, { ...same, description, action: undo, duration: 10_000 });
}

async function undoRename(applied: Applied): Promise<void> {
  const skipped = await undoApplied(applied);
  if (skipped.length === 0) toast.success(i18n.t('refactor.undone'));
  else
    toast.warning(i18n.t('refactor.undoneExcept', { count: skipped.length }), {
      description: skipped.map((p) => fileName(p)).join(', '),
    });
}
