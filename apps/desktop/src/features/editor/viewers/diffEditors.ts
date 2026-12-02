// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The comparison editors that exist. Monaco refuses to dispose a model a comparison still
 * shows, so a document's model is let go by every comparison before it is disposed.
 */
import type { editor as MonacoEditor } from 'monaco-editor';

const editors = new Set<MonacoEditor.IStandaloneDiffEditor>();

export function trackDiffEditor(ed: MonacoEditor.IStandaloneDiffEditor): () => void {
  editors.add(ed);
  return () => editors.delete(ed);
}

/** Takes `model` out of every comparison that shows it (before it is disposed). */
export function releaseFromDiffs(model: MonacoEditor.ITextModel): void {
  for (const ed of editors) {
    const m = ed.getModel();
    if (m && (m.original === model || m.modified === model)) ed.setModel(null);
  }
}
