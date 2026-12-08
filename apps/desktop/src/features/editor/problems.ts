// SPDX-License-Identifier: GPL-3.0-or-later
/** Errors and warnings of open documents (from Monaco's language services and language servers). */
import type { editor as MonacoEditor } from 'monaco-editor';
import { create } from 'zustand';

import { MERGE_SCHEME } from './git/mergeModel';
import type { MonacoApi } from './monaco/loader';
import { useEditor } from './store';

export interface Problem {
  uri: string;
  severity: 'error' | 'warning' | 'info' | 'hint';
  message: string;
  source: string | null;
  code: string | null;
  line: number;
  column: number;
  /** Last line of the problem's range. */
  endLine: number;
}

export const useProblems = create<{ byUri: Record<string, Problem[]> }>()(() => ({ byUri: {} }));

function severity(monaco: MonacoApi, s: MonacoEditor.IMarker['severity']): Problem['severity'] {
  const S = monaco.MarkerSeverity;
  if (s === S.Error) return 'error';
  if (s === S.Warning) return 'warning';
  if (s === S.Info) return 'info';
  return 'hint';
}

function toProblem(monaco: MonacoApi, m: MonacoEditor.IMarker): Problem {
  const code = typeof m.code === 'string' ? m.code : (m.code?.value ?? null);
  return {
    uri: m.resource.toString(),
    severity: severity(monaco, m.severity),
    message: m.message,
    source: m.source ?? null,
    code,
    line: m.startLineNumber,
    column: m.startColumn,
    endLine: m.endLineNumber,
  };
}

let watching = false;

/** Mirrors Monaco's markers into `useProblems` (and the Problems badge). Once. */
export function watchProblems(monaco: MonacoApi): void {
  if (watching) return;
  watching = true;
  const refresh = () => {
    const byUri: Record<string, Problem[]> = {};
    let count = 0;
    for (const m of monaco.editor.getModelMarkers({})) {
      // Markers of models that are gone (closed files) are not problems any more.
      if (!monaco.editor.getModel(m.resource)) continue;
      // The versions in the merge editor, checked out of their project.
      if (m.resource.scheme === MERGE_SCHEME) continue;
      const p = toProblem(monaco, m);
      (byUri[p.uri] ??= []).push(p);
      if (p.severity === 'error' || p.severity === 'warning') count++;
    }
    for (const list of Object.values(byUri))
      list.sort((a, b) => a.line - b.line || a.column - b.column);
    useProblems.setState({ byUri });
    useEditor.setState({ problemCount: count });
  };
  monaco.editor.onDidChangeMarkers(refresh);
  monaco.editor.onWillDisposeModel(() => setTimeout(refresh, 0));
  refresh();
}
