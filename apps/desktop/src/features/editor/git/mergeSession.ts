// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The merge of a conflicted file: a document of its own (viewer `merge`) with three versions
 * (yours, the result, theirs) as Monaco models. The result starts with every change that merged
 * cleanly applied; the conflicts are decided chunk by chunk (mergeModel.ts), or by editing the
 * result by hand. Undo and redo bring back the chunks' decisions along with the text.
 *
 * Applying writes the result to the file and stages it (git takes the conflict as resolved).
 * Files that are not text on both sides, or deleted on one, get a choice of side instead.
 */
import type { editor as MonacoEditor } from 'monaco-editor';
import { toast } from 'sonner';
import { create } from 'zustand';

import { askConfirm } from '@/components/ask';
import {
  commands,
  errorMessage,
  type GitConflictFile,
  type GitFile,
  type GitResolution,
} from '@/lib/ipc';
import i18n from '@/lib/i18n';
import type { FileRef } from '@/stores/app';

import { collect, ensureDoc, hookDoc, modelOf, saveDoc, whenLoaded } from '../documents';
import { fileName, languageFor } from '../fileTypes';
import { loadMonaco } from '../monaco/loader';
import { openDoc } from '../open';
import { addDoc, docKey, removeFromPane, updateDoc, useEditor, type MergeTarget } from '../store';
import { initialResult, linesOf, merge2, merge3, type LineRange, type MergeChunk } from './merge3';
import {
  accept,
  acceptSimple,
  ignore,
  initialStates,
  linesOfChange,
  MERGE_SCHEME,
  pendingCount,
  rangesAfterEdit,
  rangesAfterLines,
  revert,
  type ChunkState,
  type MergeSide,
  type MergeStep,
  type MergeTexts,
} from './mergeModel';
import { runInRepo } from './ops';
import { joinRepoPath, refreshGit, repoFor, type Repo } from './status';

/** What the merge editor shows of a merge. */
export interface MergeView {
  status: 'loading' | 'ready' | 'error';
  error: string | null;
  /** `text`: the three versions; `choice`: a side to keep (not text, or deleted on one side). */
  mode: 'text' | 'choice';
  file: GitConflictFile | null;
  chunks: MergeChunk[];
  states: ChunkState[];
  /** Where each chunk is in the result. */
  ranges: LineRange[];
  /** Conflicts left to decide. */
  pending: number;
  /** Applying, or taking a side. */
  busy: boolean;
}

/** The merges open, by document id. */
export const useMerges = create<{ views: Record<string, MergeView> }>()(() => ({ views: {} }));

/** The models of a merge in text mode. */
export interface MergeModels {
  ours: MonacoEditor.ITextModel;
  result: MonacoEditor.ITextModel;
  theirs: MonacoEditor.ITextModel;
}

interface Session {
  target: MergeTarget;
  /** Which load is current (a reload drops what an older one finds). */
  load: number;
  models: MergeModels | null;
  texts: MergeTexts | null;
  /** The chunks' decisions and places for each version of the result (undo, redo). */
  history: Map<number, { states: ChunkState[]; ranges: LineRange[] }>;
  /** The result's version when the merge started (unchanged: nothing to apply). */
  initial: number;
  /** A decision is being written into the result (its ranges are set, not followed). */
  writing: boolean;
  listener: { dispose(): void } | null;
}

const sessions = new Map<string, Session>();

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, opts);

export function mergeDocId(ref: FileRef): string {
  return `merge:${docKey(ref)}`;
}

const refOf = (target: MergeTarget): FileRef => ({
  source: target.source,
  path: joinRepoPath(target.root, target.path),
});

function setView(id: string, patch: Partial<MergeView>): void {
  useMerges.setState((s) => {
    const view = s.views[id];
    return view ? { views: { ...s.views, [id]: { ...view, ...patch } } } : s;
  });
}

export function mergeModels(id: string): MergeModels | null {
  return sessions.get(id)?.models ?? null;
}

/**
 * Opens the merge of conflicted file `f` of `repo` beside (or in) pane `near`; an open merge of
 * it is shown again as it is.
 */
export function openMerge(near: string | undefined, repo: Repo, f: GitFile): void {
  const target: MergeTarget = { source: repo.source, root: repo.status.root, path: f.path };
  const ref = refOf(target);
  const id = mergeDocId(ref);
  if (!useEditor.getState().docs[id]) {
    addDoc({
      id,
      ref: null,
      name: t('merge.tabName', { name: fileName(ref.path) }),
      viewer: 'merge',
      diff: null,
      merge: target,
      pull: null,
      newPull: null,
      language: languageFor(fileName(ref.path)),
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
    hookDoc(id, { save: () => applyMerge(id), dispose: () => dropSession(id) });
  }
  if (!sessions.has(id)) void loadMerge(id);
  openDoc(id, null, near ? { near } : {});
}

function emptyView(): MergeView {
  return {
    status: 'loading',
    error: null,
    mode: 'text',
    file: null,
    chunks: [],
    states: [],
    ranges: [],
    pending: 0,
    busy: false,
  };
}

function disposeModels(s: Session): void {
  s.listener?.dispose();
  s.listener = null;
  s.models?.ours.dispose();
  s.models?.result.dispose();
  s.models?.theirs.dispose();
  s.models = null;
}

function dropSession(id: string): void {
  const s = sessions.get(id);
  if (s) disposeModels(s);
  sessions.delete(id);
  useMerges.setState((st) => ({
    views: Object.fromEntries(Object.entries(st.views).filter(([k]) => k !== id)),
  }));
}

/** Reads the conflict of merge `id` (again, dropping what was decided). */
export async function loadMerge(id: string): Promise<void> {
  const target = useEditor.getState().docs[id]?.merge;
  if (!target) return;
  const prev = sessions.get(id);
  if (prev) disposeModels(prev);
  const session: Session = {
    target,
    load: (prev?.load ?? 0) + 1,
    models: null,
    texts: null,
    history: new Map(),
    initial: 0,
    writing: false,
    listener: null,
  };
  sessions.set(id, session);
  useMerges.setState((s) => ({ views: { ...s.views, [id]: emptyView() } }));
  updateDoc(id, { dirty: false });
  const current = () => sessions.get(id) === session;
  try {
    const file = await commands.gitConflict(target.source, target.root, target.path);
    if (!current()) return;
    if (!file) {
      setView(id, { status: 'error', error: t('merge.notConflicted') });
      return;
    }
    const ours = file.ours?.text ?? null;
    const theirs = file.theirs?.text ?? null;
    if (ours === null || theirs === null) {
      setView(id, { status: 'ready', mode: 'choice', file });
      return;
    }
    const monaco = await loadMonaco();
    if (!current()) return;
    const o = linesOf(ours).lines;
    const th = linesOf(theirs).lines;
    const baseText = file.base?.text ?? null;
    const { base, merge } =
      baseText === null
        ? merge2(o, th)
        : { base: linesOf(baseText).lines, merge: merge3(linesOf(baseText).lines, o, th) };
    const start = initialResult(merge, base, o, th);
    const name = fileName(target.path);
    const language = languageFor(name);
    const model = (side: keyof MergeModels, lines: string[]) =>
      monaco.editor.createModel(
        lines.join('\n'),
        language,
        monaco.Uri.from({
          scheme: MERGE_SCHEME,
          path: `/${String(session.load)}/${side}/${name}`,
          query: id,
        }),
      );
    const models: MergeModels = {
      ours: model('ours', o),
      result: model('result', start.lines),
      theirs: model('theirs', th),
    };
    session.models = models;
    session.texts = { base, ours: o, theirs: th };
    session.initial = models.result.getAlternativeVersionId();
    const states = initialStates(merge.chunks);
    session.history.set(session.initial, { states, ranges: start.ranges });
    session.listener = models.result.onDidChangeContent((e) => followEdit(id, session, e));
    setView(id, {
      status: 'ready',
      mode: 'text',
      file,
      chunks: merge.chunks,
      states,
      ranges: start.ranges,
      pending: pendingCount(states),
    });
  } catch (e) {
    if (current()) setView(id, { status: 'error', error: errorMessage(e) });
  }
}

/** Keeps the chunks with the result's text as it is edited, undone and redone. */
function followEdit(id: string, s: Session, e: MonacoEditor.IModelContentChangedEvent): void {
  if (s.writing || !s.models) return;
  const version = s.models.result.getAlternativeVersionId();
  const view = useMerges.getState().views[id];
  if (!view) return;
  const known = e.isUndoing || e.isRedoing ? s.history.get(version) : undefined;
  if (known) {
    setView(id, { ...known, pending: pendingCount(known.states) });
  } else {
    let ranges = view.ranges;
    for (const c of e.changes) {
      const { a, b, n } = linesOfChange(c);
      ranges = rangesAfterLines(ranges, a, b, n);
    }
    s.history.set(version, { states: view.states, ranges });
    setView(id, { ranges });
  }
  updateDoc(id, { dirty: version !== s.initial });
}

/** Writes decision `step` of chunk `i` into the result, as one step to undo. */
function write(id: string, i: number, step: MergeStep): void {
  const s = sessions.get(id);
  const view = useMerges.getState().views[id];
  const model = s?.models?.result;
  if (!s || !view || !model) return;
  const { start, end, lines } = step.edit;
  const count = model.getLineCount();
  let range: { sl: number; sc: number; el: number; ec: number };
  let text: string;
  if (end < count) {
    range = { sl: start + 1, sc: 1, el: end + 1, ec: 1 };
    text = lines.map((l) => `${l}\n`).join('');
  } else if (start > 0) {
    // Up to the end: the line break before the chunk goes with it.
    range = {
      sl: start,
      sc: model.getLineMaxColumn(start),
      el: count,
      ec: model.getLineMaxColumn(count),
    };
    text = lines.map((l) => `\n${l}`).join('');
  } else {
    range = { sl: 1, sc: 1, el: count, ec: model.getLineMaxColumn(count) };
    text = lines.join('\n');
  }
  s.writing = true;
  try {
    model.pushStackElement();
    model.pushEditOperations(
      [],
      [
        {
          range: {
            startLineNumber: range.sl,
            startColumn: range.sc,
            endLineNumber: range.el,
            endColumn: range.ec,
          },
          text,
        },
      ],
      () => null,
    );
    model.pushStackElement();
  } finally {
    s.writing = false;
  }
  const states = view.states.map((st, j) => (j === i ? step.state : st));
  const ranges = rangesAfterEdit(view.ranges, i, step.edit);
  s.history.set(model.getAlternativeVersionId(), { states, ranges });
  setView(id, { states, ranges, pending: pendingCount(states) });
  updateDoc(id, { dirty: model.getAlternativeVersionId() !== s.initial });
}

function chunkOf(id: string, i: number) {
  const s = sessions.get(id);
  const view = useMerges.getState().views[id];
  const chunk = view?.chunks[i];
  const state = view?.states[i];
  const range = view?.ranges[i];
  if (!s?.texts || !view || !chunk || !state || !range) return null;
  return { texts: s.texts, view, chunk, state, range };
}

/** Takes `side`'s lines of chunk `i` into the result (» or «). */
export function acceptChunk(id: string, i: number, side: MergeSide): void {
  const c = chunkOf(id, i);
  const step = c && accept(c.texts, c.chunk, c.state, c.range, side);
  if (step) write(id, i, step);
}

/** Ignores `side`'s change in chunk `i` (✕). */
export function ignoreChunk(id: string, i: number, side: MergeSide): void {
  const c = chunkOf(id, i);
  const state = c && ignore(c.state, side);
  if (!c || !state) return;
  const states = c.view.states.map((st, j) => (j === i ? state : st));
  const s = sessions.get(id);
  const version = s?.models?.result.getAlternativeVersionId();
  if (s && version !== undefined) s.history.set(version, { states, ranges: c.view.ranges });
  setView(id, { states, pending: pendingCount(states) });
}

/** Puts the base back where `side`'s change in chunk `i` merged on its own. */
export function revertChunk(id: string, i: number, side: MergeSide): void {
  const c = chunkOf(id, i);
  const step = c && revert(c.texts, c.chunk, c.state, c.range, side);
  if (step) write(id, i, step);
}

/** Resolves every simple conflict left by applying both sides. */
export function resolveSimple(id: string): void {
  const view = useMerges.getState().views[id];
  if (!view) return;
  // Later chunks first: earlier ones keep their place.
  for (let i = view.chunks.length - 1; i >= 0; i--) {
    const c = chunkOf(id, i);
    const step = c && acceptSimple(c.chunk, c.state, c.range);
    if (step) write(id, i, step);
  }
}

/** Whether merge `id` has simple conflicts left. */
export function hasSimple(view: MergeView): boolean {
  return view.chunks.some((c, i) => {
    const st = view.states[i];
    return c.simple !== null && st?.ours === 'pending' && st.theirs === 'pending';
  });
}

/** Closes merge `id` wherever it is shown. */
function closeMerge(id: string): void {
  updateDoc(id, { dirty: false });
  for (const [paneId, p] of Object.entries(useEditor.getState().panes)) {
    if (p.docs.includes(id)) removeFromPane(paneId, id);
  }
  collect([id]);
}

const repoOf = (target: MergeTarget) => repoFor(target.source, refOf(target).path);

/** Runs `action` in the repository of `target` (or directly, if it is not known yet). */
async function inRepo(target: MergeTarget, action: () => Promise<unknown>): Promise<boolean> {
  const repo = repoOf(target);
  if (repo) return runInRepo(repo, action, { writes: true });
  try {
    await action();
    return true;
  } catch (e) {
    toast.error(errorMessage(e));
    return false;
  } finally {
    void refreshGit(target.source, target.root, { force: true });
  }
}

/**
 * Applies merge `id`: writes the result to the file, stages it (the conflict is resolved) and
 * closes the merge. Asks first while conflicts are left.
 */
export async function applyMerge(id: string): Promise<boolean> {
  const s = sessions.get(id);
  const view = useMerges.getState().views[id];
  if (!s?.models || view?.mode !== 'text' || view.busy) return false;
  const name = fileName(s.target.path);
  if (view.pending > 0) {
    const ok = await askConfirm({
      title: t('merge.unresolvedTitle', { count: view.pending }),
      description: t('merge.unresolvedBody', { name }),
      confirm: t('merge.applyAnyway'),
    });
    if (!ok) return false;
  }
  setView(id, { busy: true });
  try {
    const ref = refOf(s.target);
    const fileId = docKey(ref);
    const wasOpen = Boolean(useEditor.getState().docs[fileId]);
    ensureDoc(ref, wasOpen ? undefined : 'text');
    await whenLoaded(fileId);
    const file = modelOf(fileId);
    if (!file) {
      toast.error(useEditor.getState().docs[fileId]?.error ?? t('editor.notText'));
      return false;
    }
    file.pushStackElement();
    file.pushEditOperations(
      [],
      [{ range: file.getFullModelRange(), text: s.models.result.getValue() }],
      () => null,
    );
    file.pushStackElement();
    const saved = await saveDoc(fileId);
    if (!wasOpen) collect([fileId]);
    if (!saved) return false;
    const staged = await inRepo(s.target, () =>
      commands.gitStage(s.target.source, s.target.root, [s.target.path]),
    );
    if (!staged) return false;
    closeMerge(id);
    toast.success(t('merge.applied', { name }));
    return true;
  } finally {
    setView(id, { busy: false });
  }
}

/** The label of each way out of a conflict, for asking and for menus. */
export function resolutionLabel(how: GitResolution): string {
  return t(`merge.take.${how}`);
}

/**
 * Resolves the conflict of `target` with a whole side, or by deleting the file (git checks
 * that side out and stages it), and closes its merge if one is open. Asks first when the merge
 * has changes that would be lost.
 */
export async function takeSide(target: MergeTarget, how: GitResolution): Promise<boolean> {
  const id = mergeDocId(refOf(target));
  const doc = useEditor.getState().docs[id];
  const name = fileName(target.path);
  if (doc?.dirty) {
    const ok = await askConfirm({
      title: t('merge.discardTitle', { name }),
      description: t('merge.discardBody'),
      confirm: resolutionLabel(how),
      danger: true,
    });
    if (!ok) return false;
  }
  if (how === 'delete' && !doc?.dirty) {
    const ok = await askConfirm({
      title: t('merge.deleteTitle', { name }),
      description: t('merge.deleteBody'),
      confirm: t('merge.take.delete'),
      danger: true,
    });
    if (!ok) return false;
  }
  if (doc) setView(id, { busy: true });
  const done = await inRepo(target, () =>
    commands.gitResolve(target.source, target.root, target.path, how),
  );
  if (doc) setView(id, { busy: false });
  if (!done) return false;
  if (doc) closeMerge(id);
  toast.success(t('merge.resolved', { name }));
  return true;
}
