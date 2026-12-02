// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Vim key bindings for the code editor (Settings → Editor → Key bindings): normal, insert,
 * visual and replace modes, motions, operators, registers, macros, marks and `/` search, with
 * a status line for the mode and `:` commands. `:w`, `:q`, `:wq`/`:x`, `:wa` and `:e <file>`
 * work on the editor's documents. Loaded only when it is turned on.
 */
import type { editor as MonacoEditor, IDisposable } from 'monaco-editor';
import type * as VimApi from 'monaco-vim';

import { useApp } from '@/stores/app';

import { closeDoc, docOfUri, saveAll, saveDoc } from './documents';
import { openInEditor, parentPath } from './open';
import { useEditor } from './store';

type VimModule = typeof VimApi;

let loading: Promise<VimModule> | null = null;

interface Cm {
  editor: MonacoEditor.ICodeEditor;
}
interface ExParams {
  args?: string[];
}

/** The document, editor tab and group an editor shows. */
function where(ed: MonacoEditor.ICodeEditor) {
  const model = ed.getModel();
  const docId = model ? docOfUri(model.uri) : null;
  if (!docId) return null;
  const node = ed.getContainerDomNode().closest<HTMLElement>('[data-editor-tab]');
  const tabId = node?.dataset.editorTab ?? null;
  const w = tabId ? useEditor.getState().workspaces[tabId] : undefined;
  const group = w?.groups.find((g) => g.active === docId);
  return { docId, tabId, groupId: group?.id ?? null };
}

async function quit(ed: MonacoEditor.ICodeEditor, save: boolean): Promise<void> {
  const at = where(ed);
  if (!at?.tabId || !at.groupId) return;
  if (save && !(await saveDoc(at.docId))) return;
  await closeDoc(at.tabId, at.groupId, at.docId);
}

function defineCommands(vim: VimModule): void {
  const { Vim } = vim.VimMode as unknown as {
    Vim: { defineEx: (name: string, prefix: string, fn: (cm: Cm, p: ExParams) => void) => void };
  };
  Vim.defineEx('write', 'w', (cm) => {
    const at = where(cm.editor);
    if (at) void saveDoc(at.docId);
  });
  Vim.defineEx('wall', 'wa', (cm) => {
    const at = where(cm.editor);
    if (at?.tabId) void saveAll(at.tabId);
  });
  Vim.defineEx('quit', 'q', (cm) => void quit(cm.editor, false));
  Vim.defineEx('wq', 'wq', (cm) => void quit(cm.editor, true));
  Vim.defineEx('xit', 'x', (cm) => void quit(cm.editor, true));
  Vim.defineEx('edit', 'e', (cm, p) => {
    const at = where(cm.editor);
    const name = p.args?.join(' ').trim();
    const doc = at ? useEditor.getState().docs[at.docId] : undefined;
    if (!at?.tabId || !name || !doc?.ref) return;
    const tab = useApp.getState().tabs.find((t) => t.id === at.tabId);
    const base = tab?.kind === 'editor' && tab.root ? tab.root.path : parentPath(doc.ref.path);
    const absolute = /^([/\\~]|[A-Za-z]:)/.test(name);
    const sep = base.includes('\\') && !base.includes('/') ? '\\' : '/';
    const path = absolute ? name : `${base.replace(/[\\/]+$/, '')}${sep}${name}`;
    openInEditor({ source: doc.ref.source, path, tabId: at.tabId });
  });
}

/** Turns on Vim bindings in `ed`, with its status line in `status`. */
export async function enableVim(
  ed: MonacoEditor.IStandaloneCodeEditor,
  status: HTMLElement,
): Promise<IDisposable> {
  const first = !loading;
  loading ??= import('monaco-vim');
  const vim = await loading;
  if (first) defineCommands(vim);
  const adapter = vim.initVimMode(ed, status);
  return { dispose: () => adapter.dispose() };
}
