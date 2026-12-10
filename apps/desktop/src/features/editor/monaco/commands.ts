// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Termwire's editor commands as global Monaco commands (`termwire.…`), so key bindings can name
 * them: Monaco gives an action added to one editor (`addAction`) a command id of that editor
 * only, which a keymap cannot bind. Each command runs on the editor the keyboard is in (or, from
 * a menu or the command palette, the one it was in last).
 *
 * Commands are defined once, wherever their code lives (`defineEditorCommand`); they are
 * registered with Monaco when it loads, or right away when it has loaded already.
 */
import type { editor, IDisposable } from 'monaco-editor';

import type { MonacoApi } from './loader';

/** Ids of Termwire's editor commands (key bindings and menus refer to them). */
export const EditorCommand = {
  /** IntelliJ's Go to Declaration or Usages (Ctrl/Cmd+click, Ctrl/Cmd+B). */
  gotoDeclaration: 'termwire.gotoDeclaration',
  /** Go to the implementations of the symbol (Ctrl/Cmd+Alt+click, Ctrl/Cmd+Alt+B). */
  gotoImplementation: 'termwire.gotoImplementation',
  /** Go to the declaration of the symbol's type (Ctrl/Cmd+Shift+click, Ctrl/Cmd+Shift+B). */
  gotoTypeDeclaration: 'termwire.gotoTypeDeclaration',
  /** The usages of the symbol in a popup at the cursor (IntelliJ's Show Usages). */
  showUsages: 'termwire.showUsages',
  /** The usages of the symbol in the explorer's Usages view (IntelliJ's Find Usages). */
  findUsages: 'termwire.findUsages',
  /** Rename the symbol everywhere. */
  rename: 'termwire.rename',
  /** IntelliJ's Toggle Case: the selection (or the word) in capitals, or back in small letters. */
  toggleCase: 'termwire.toggleCase',
  /** IntelliJ's column selection mode: Shift with the arrows and the mouse select a block. */
  toggleColumnSelection: 'termwire.toggleColumnSelection',
  /** Back to where the last jump (to a declaration, a usage…) started. */
  navigateBack: 'termwire.navigateBack',
  /** Forward again to where Back came from. */
  navigateForward: 'termwire.navigateForward',
} as const;

export type EditorCommandId = (typeof EditorCommand)[keyof typeof EditorCommand];

type Run = (ed: editor.ICodeEditor) => unknown;

const defined = new Map<string, Run>();
const registered = new Map<string, IDisposable>();
let monacoRef: MonacoApi | null = null;
/** The editor the keyboard was in last. */
let lastFocused: editor.ICodeEditor | null = null;

/** The editor a command runs on: the one with the keyboard, else the one that had it last. */
export function commandTarget(m: MonacoApi): editor.ICodeEditor | null {
  const editors = m.editor.getEditors();
  const focused = editors.find((e) => e.hasTextFocus()) ?? editors.find((e) => e.hasWidgetFocus());
  if (focused) return focused;
  return lastFocused && editors.includes(lastFocused) ? lastFocused : null;
}

function register(m: MonacoApi, id: string, run: Run): void {
  registered.get(id)?.dispose();
  registered.set(
    id,
    m.editor.registerCommand(id, () => {
      const ed = commandTarget(m);
      if (ed?.getModel()) void run(ed);
    }),
  );
}

/** Defines (or redefines) editor command `id`. */
export function defineEditorCommand(id: EditorCommandId, run: Run): void {
  defined.set(id, run);
  if (monacoRef) register(monacoRef, id, run);
}

/** Runs editor command `id` on `ed` (menus, the editor's own actions). */
export function runEditorCommand(id: EditorCommandId, ed: editor.ICodeEditor): void {
  const run = defined.get(id);
  if (run && ed.getModel()) void run(ed);
}

/** Whether editor command `id` is defined (its feature is loaded). */
export function hasEditorCommand(id: EditorCommandId): boolean {
  return defined.has(id);
}

/** Registers the defined commands with Monaco (once, when it loads). */
export function installEditorCommands(m: MonacoApi): void {
  if (monacoRef) return;
  monacoRef = m;
  for (const [id, run] of defined) register(m, id, run);
  m.editor.onDidCreateEditor((ed) => {
    ed.onDidFocusEditorWidget(() => (lastFocused = ed));
    ed.onDidDispose(() => {
      if (lastFocused === ed) lastFocused = null;
    });
  });
}
