// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The local AI's entries in Monaco: "Ask AI…" and "Explain with AI" in the editor's context
 * menu, and "Fix with AI" as a quick fix of every diagnostic. They are hidden in builds
 * without the local AI.
 */
import type { IDisposable, editor as MonacoEditor } from 'monaco-editor';

import i18n from '@/lib/i18n';

import { allEditors } from '../CodeEditor';
import type { MonacoApi } from '../monaco/loader';
import { AI_CONTEXT_KEY, aiBuiltIn, trackAiContextKey } from './availability';
import { askAi, explainAi, fixWithAi, type FixRequest } from './session';

const FIX_COMMAND = 'termwire.fixWithAi';
/** Quick fixes offered for one spot (several diagnostics can overlap). */
const MAX_FIXES = 3;

let installed: IDisposable[] | null = null;

const noop = () => undefined;

/** The editor showing `uri`, preferring the focused one, with its group. */
function editorFor(uri: string): string | null {
  let found: string | null = null;
  for (const [groupId, ed] of allEditors()) {
    if (ed.getModel()?.uri.toString() !== uri) continue;
    if (ed.hasTextFocus()) return groupId;
    found ??= groupId;
  }
  return found;
}

function severity(
  monaco: MonacoApi,
  s: MonacoEditor.IMarkerData['severity'],
): FixRequest['severity'] {
  const S = monaco.MarkerSeverity;
  if (s === S.Error) return 'error';
  if (s === S.Warning) return 'warning';
  if (s === S.Info) return 'info';
  return 'hint';
}

/** "Fix with AI" quick fixes for diagnostics, for every language. Once. */
function installFixes(monaco: MonacoApi): void {
  if (installed) return;
  installed = [
    monaco.editor.registerCommand(FIX_COMMAND, (_accessor, uri: string, fix: FixRequest) => {
      const groupId = editorFor(uri);
      if (groupId) void fixWithAi(groupId, fix);
    }),
    monaco.languages.registerCodeActionProvider('*', {
      provideCodeActions: (model, _range, context) => {
        if (!aiBuiltIn() || context.markers.length === 0) return { actions: [], dispose: noop };
        const markers = context.markers.slice(0, MAX_FIXES);
        const title = i18n.t('editorAi.fix');
        return {
          actions: markers.map((m) => {
            const code = typeof m.code === 'string' ? m.code : (m.code?.value ?? null);
            const fix: FixRequest = {
              message: m.message,
              severity: severity(monaco, m.severity),
              line: m.startLineNumber,
              endLine: m.endLineNumber,
              source: m.source ?? null,
              code,
            };
            const short = m.message.length > 60 ? `${m.message.slice(0, 59)}…` : m.message;
            return {
              title: markers.length > 1 ? `${title}: ${short}` : title,
              kind: 'quickfix',
              diagnostics: [m],
              command: { id: FIX_COMMAND, title, arguments: [model.uri.toString(), fix] },
            };
          }),
          dispose: noop,
        };
      },
    }),
  ];
}

/** Adds the AI entries to an editor's context menu (and the quick fixes, once). */
export function addAiActions(
  monaco: MonacoApi,
  ed: MonacoEditor.IStandaloneCodeEditor,
  groupId: string,
): void {
  trackAiContextKey(ed);
  installFixes(monaco);
  ed.addAction({
    id: 'termwire.askAi',
    label: i18n.t('editorAi.ask'),
    contextMenuGroupId: 'termwire-ai',
    contextMenuOrder: 1,
    precondition: `${AI_CONTEXT_KEY} && !editorReadonly`,
    run: () => void askAi(groupId),
  });
  ed.addAction({
    id: 'termwire.explainAi',
    label: i18n.t('editorAi.explain'),
    contextMenuGroupId: 'termwire-ai',
    contextMenuOrder: 2,
    precondition: AI_CONTEXT_KEY,
    run: () => void explainAi(groupId),
  });
}
