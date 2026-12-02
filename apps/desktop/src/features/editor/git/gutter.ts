// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Change markers in the editor's gutter: lines added, changed or deleted compared with the
 * file's staged version (the index, as in VS Code: what `git diff` shows). The original is
 * read when a document of a repository is shown and again when the file's git status changes
 * (a commit, staging); markers follow edits (debounced) and saves.
 */
import type { editor as MonacoEditor } from 'monaco-editor';
import { useEffect } from 'react';

import { commands } from '@/lib/ipc';
import type { FileRef } from '@/stores/app';

import { modelOf } from '../documents';
import { monacoIfLoaded } from '../monaco/loader';
import { useEditor } from '../store';
import { diffLines, gutterMarks, splitLines } from './lineDiff';
import { fileStatus, repoFor, useGit } from './status';

/** Wait after an edit before the markers are computed again (milliseconds). */
const DEBOUNCE = 250;

const originals = new Map<string, { sig: string; text: string | null }>();
const pending = new Map<string, string>();
const decorations = new Map<string, string[]>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

function cssColor(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888';
}

function setMarks(docId: string, model: MonacoEditor.ITextModel, original: string | null): void {
  const monaco = monacoIfLoaded();
  if (!monaco || model.isDisposed()) return;
  const next: MonacoEditor.IModelDeltaDecoration[] = [];
  if (original !== null) {
    const colors = {
      added: cssColor('--success'),
      modified: cssColor('--info'),
      deleted: cssColor('--danger'),
    };
    const lines = model.getLineCount();
    for (const m of gutterMarks(diffLines(splitLines(original), model.getLinesContent()))) {
      const top = m.kind === 'deleted' && m.start === 0;
      const start = Math.min(lines, Math.max(1, top ? 1 : m.start));
      const end = Math.min(lines, Math.max(start, m.end));
      next.push({
        range: { startLineNumber: start, startColumn: 1, endLineNumber: end, endColumn: 1 },
        options: {
          isWholeLine: true,
          linesDecorationsClassName: `tw-git-gutter tw-git-${top ? 'deleted-top' : m.kind}`,
          overviewRuler: {
            color: colors[m.kind],
            position: monaco.editor.OverviewRulerLane.Left,
          },
          minimap: { color: colors[m.kind], position: monaco.editor.MinimapPosition.Gutter },
        },
      });
    }
  }
  const old = decorations.get(docId) ?? [];
  if (old.length === 0 && next.length === 0) return;
  decorations.set(docId, model.deltaDecorations(old, next));
}

function update(docId: string): void {
  const model = modelOf(docId);
  if (!model) return;
  setMarks(docId, model, originals.get(docId)?.text ?? null);
}

function schedule(docId: string): void {
  const t = timers.get(docId);
  if (t) clearTimeout(t);
  timers.set(
    docId,
    setTimeout(() => {
      timers.delete(docId);
      update(docId);
    }, DEBOUNCE),
  );
}

/** Reads the staged version of `ref` unless it is known for `sig` already. */
async function loadOriginal(docId: string, ref: FileRef, sig: string): Promise<void> {
  if (originals.get(docId)?.sig === sig || pending.get(docId) === sig) return;
  pending.set(docId, sig);
  let text: string | null = null;
  try {
    text = await commands.gitOriginal(ref.source, ref.path, 'index');
  } catch {
    // Binary, too large or git failed: no markers.
  }
  // A newer request for this document wins.
  if (pending.get(docId) !== sig) return;
  pending.delete(docId);
  originals.set(docId, { sig, text });
  update(docId);
}

function clear(docId: string): void {
  originals.delete(docId);
  pending.delete(docId);
  const model = modelOf(docId);
  if (model) setMarks(docId, model, null);
}

/**
 * Keeps the gutter markers of documents `docIds` (the ones shown) up to date while `enabled`.
 */
export function useGitGutters(docIds: string[], enabled: boolean): void {
  // Re-run when a document finishes loading or shows in another viewer (ids hold newlines).
  const docsKey = useEditor((s) =>
    JSON.stringify(
      docIds.map((id) => {
        const d = s.docs[id];
        return d?.ref && d.state === 'ready' ? [id, d.viewer] : null;
      }),
    ),
  );
  const repos = useGit((s) => s.repos);
  useEffect(() => {
    if (!enabled) return;
    const subs: { dispose: () => void }[] = [];
    for (const entry of JSON.parse(docsKey) as ([string, string] | null)[]) {
      const docId = entry?.[0];
      if (!docId) continue;
      const doc = useEditor.getState().docs[docId];
      const model = modelOf(docId);
      if (!doc?.ref || !model) continue;
      const repo = repoFor(doc.ref.source, doc.ref.path, repos);
      const f = repo ? fileStatus(repo, doc.ref.path) : null;
      if (!repo || f?.unstaged === 'untracked') {
        clear(docId);
        continue;
      }
      // What the staged version depends on: the commit and the file's status.
      const sig = `${repo.status.commit ?? ''}:${f?.staged ?? ''}:${f?.unstaged ?? ''}`;
      void loadOriginal(docId, doc.ref, sig);
      update(docId);
      subs.push(model.onDidChangeContent(() => schedule(docId)));
    }
    return () => {
      for (const s of subs) s.dispose();
    };
  }, [docsKey, repos, enabled]);
}

/** Forgets the originals of documents that are gone. */
export function pruneGutters(open: Set<string>): void {
  for (const id of [...originals.keys()]) if (!open.has(id)) originals.delete(id);
  for (const id of [...decorations.keys()]) if (!open.has(id)) decorations.delete(id);
}
