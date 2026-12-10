// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Running code from the editor in the terminal beside it: the current file with its interpreter
 * (saved first), or the selected lines as they are. Remote files run on their server, since a
 * new terminal for them starts there.
 */
import type { editor } from 'monaco-editor';
import { toast } from 'sonner';

import { queryClient } from '@/lib/queries';
import i18n from '@/lib/i18n';
import type { FsSource, PlatformInfo } from '@/lib/ipc';
import { useApp } from '@/stores/app';

import { sendInput, terminalRegistry } from '../terminal/registry';
import { textKeys } from '../terminal/sanitize';
import { autoSaveAll, saveDoc } from './documents';
import { useEditor, type EditorDoc } from './store';
import { editorTerminal } from './terminal';

/** How a file of a language runs (`%f`: its quoted path). */
const RUNNERS: Record<string, string> = {
  shell: 'bash %f',
  python: 'python3 %f',
  javascript: 'node %f',
  ruby: 'ruby %f',
  perl: 'perl %f',
  php: 'php %f',
  lua: 'lua %f',
  r: 'Rscript %f',
  go: 'go run %f',
  powershell: 'pwsh -File %f',
  julia: 'julia %f',
  elixir: 'elixir %f',
  swift: 'swift %f',
  kotlin: 'kotlinc -script %f',
  dart: 'dart run %f',
  tcl: 'tclsh %f',
};

/** Whether a terminal for files of `source` is a Windows shell (quoting differs there). */
export function windowsShell(source: FsSource | undefined): boolean {
  if (source?.type !== 'local') return false;
  return queryClient.getQueryData<PlatformInfo>(['platform'])?.kind === 'windows';
}

function windowsLocal(doc: EditorDoc): boolean {
  return windowsShell(doc.ref?.source);
}

/**
 * `path` quoted for the shell it runs in: POSIX single quotes, or on Windows PowerShell's
 * (single quotes too, `'` doubled; double quotes would expand `$(…)` there).
 */
export function quotePath(path: string, windows: boolean): string {
  if (/^[\w./:@%+=,-]+$/.test(path)) return path;
  return windows ? `'${path.replace(/'/g, "''")}'` : `'${path.replace(/'/g, `'\\''`)}'`;
}

/** The command that runs `doc`'s file, or `null` when its language has no runner. */
export function runCommand(doc: EditorDoc, windows = windowsLocal(doc)): string | null {
  if (!doc.ref) return null;
  const runner = RUNNERS[doc.language];
  if (!runner) return null;
  const quoted = quotePath(doc.ref.path, windows);
  // A function, so `$&`, `$$`… in the path are not replacement patterns.
  return runner.replace('%f', () => quoted);
}

/**
 * Sends `text` to the terminal beside editor pane `paneId`, opening one if needed, and runs it
 * (`run` false: only types it, for the user to run). Returns the terminal's id.
 */
export function toTerminal(paneId: string, text: string, run = true): string | null {
  // Several lines (a selection) stay one command, as pasted (see `textKeys`).
  const input = `${textKeys(text)}${run ? '\r' : ''}`;
  const term = editorTerminal(paneId, input);
  if (!term?.existing) return term?.id ?? null;
  // An existing terminal takes it now; one still starting gets it once it has connected.
  if (terminalRegistry.get(term.id)) sendInput([term.id], input);
  else useApp.getState().updateTab(term.id, { initialInput: input });
  return term.id;
}

/** Runs the file of `doc` (saved first) in the terminal beside editor pane `paneId`. */
export async function runFile(paneId: string, doc: EditorDoc): Promise<void> {
  const command = runCommand(doc);
  if (!command) {
    toast.info(i18n.t('editor.noRunner', { language: doc.language }));
    return;
  }
  // Auto save saves the other open files too (the file may use them).
  await autoSaveAll();
  if (useEditor.getState().docs[doc.id]?.dirty && !(await saveDoc(doc.id, { quiet: true }))) return;
  toTerminal(paneId, command);
}

/** Runs the selected lines (or the cursor's line) of `ed` in the terminal beside it. */
export function runSelection(paneId: string, ed: editor.ICodeEditor): void {
  const model = ed.getModel();
  const sel = ed.getSelection();
  if (!model || !sel) return;
  const text = sel.isEmpty()
    ? model.getLineContent(sel.startLineNumber)
    : model.getValueInRange(sel).replace(/\r?\n$/, '');
  if (text.trim() === '') return;
  // Each line runs in turn, as if typed.
  toTerminal(paneId, text.replace(/\r?\n/g, '\r'));
  // Keep the cursor moving down, as in other editors.
  if (sel.isEmpty() && sel.startLineNumber < model.getLineCount())
    ed.setPosition({ lineNumber: sel.startLineNumber + 1, column: 1 });
}
