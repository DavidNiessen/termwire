// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Which language server serves which file. A text document on this device in a language a
 * server handles is served by that server in the file's project folder (the workspace or
 * project folder around it, such as a Cargo workspace or a pnpm monorepo, within its
 * repository; see `projectRoot`), one server for all the files of that folder. A
 * server starts only in a folder the user trusted; otherwise the editor offers to start it.
 * Servers stop a minute after their last document closes, and when the vault locks.
 */
import type { editor, IDisposable, Uri } from 'monaco-editor';
import { toast } from 'sonner';
import { create } from 'zustand';

import { askConfirm } from '@/components/ask';
import {
  commands,
  isMockIpc,
  type LspServerInfo,
  type LspServerPref,
  errorMessage,
} from '@/lib/ipc';
import i18n from '@/lib/i18n';
import { queryClient } from '@/lib/queries';
import { useApp } from '@/stores/app';

import { isSameOrInside } from '../../sftp/paths';
import {
  collect,
  docOfUri,
  ensureDoc,
  ensureLoaded,
  languageOfText,
  libraryDoc,
  libraryDocOf,
  modelOf,
  onDocSaved,
  refillLibraryDoc,
  revealAt,
} from '../documents';
import { localPathOf } from '../fileUri';
import type { MonacoApi } from '../monaco/loader';
import { openDoc, openInEditor } from '../open';
import { docKey, openDocIds, useEditor, without } from '../store';
import {
  initKinds,
  LanguageClient,
  serverUri as serverUriOf,
  toWorkspaceEdit,
  type ClientStatus,
} from './client';
import { decompiledLanguage, isClassFile, libraryFileName } from './library';
import { findProjectRoot } from './projectRoot';
import type * as L from './types';

export const LSP_DOC = 'editor-lsp';

/** The settings document `editor-lsp`: the user's servers and the trusted folders. */
export interface LspPrefs {
  servers: LspServerPref[];
  trusted: string[];
}
const IDLE_MS = 60_000;

export interface ServerState {
  serverId: string;
  name: string;
  root: string;
  status: ClientStatus | 'untrusted';
  message?: string;
  progress?: string | null;
}

interface LspStore {
  servers: LspServerInfo[] | null;
  /** By `serverId\nroot`. */
  states: Record<string, ServerState>;
  /** By model URI: the key of the server that serves (or could serve) it. */
  byUri: Record<string, string>;
}

export const useLsp = create<LspStore>()(() => ({ servers: null, states: {}, byUri: {} }));

const clients = new Map<string, LanguageClient>();
const idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
const offered = new Set<string>();
/** Documents (by URI) whose server was just installed for them: start it without the toast. */
const startAfterInstall = new Set<string>();
let monacoRef: MonacoApi | null = null;
const watching: IDisposable[] = [];
let tsOff = false;

const keyOf = (serverId: string, root: string) => `${serverId}\n${root}`;

function setState(
  key: string,
  patch: Partial<ServerState> & Pick<ServerState, 'serverId' | 'name' | 'root'>,
) {
  useLsp.setState((s) => ({
    states: {
      ...s.states,
      [key]: { status: 'starting', ...s.states[key], ...patch },
    },
  }));
}

/** The settings document `editor-lsp` (device-only). */
export async function loadPrefs(): Promise<LspPrefs> {
  const v = (await commands.getSettings(LSP_DOC).catch(() => null)) as Partial<LspPrefs> | null;
  return { servers: v?.servers ?? [], trusted: v?.trusted ?? [] };
}

export async function savePrefs(prefs: LspPrefs): Promise<void> {
  await commands.saveSettings(LSP_DOC, prefs, true);
  queryClient.setQueryData(['settings', LSP_DOC], prefs);
  // The trusted folders also decide whether a repository's hooks and filters run.
  void queryClient.invalidateQueries({ queryKey: ['gitRepoCode'] });
  await refreshServers();
}

/** Re-reads the servers (after the settings changed) and serves the open documents again. */
export async function refreshServers(): Promise<void> {
  try {
    const servers = await commands.lspServers();
    useLsp.setState({ servers });
  } catch {
    useLsp.setState({ servers: [] });
  }
  const m = monacoRef;
  if (!m) return;
  await restartMoved();
  await Promise.all(m.editor.getModels().map((model) => consider(model)));
}

/** Whether server `now` starts another program, or another way, than `then` did. */
export function startsDifferently(then: LspServerInfo, now: LspServerInfo): boolean {
  return (
    then.path !== now.path ||
    then.command !== now.command ||
    then.args.length !== now.args.length ||
    then.args.some((a, i) => a !== now.args[i])
  );
}

/**
 * Restarts the running servers whose program changed (Termwire installed the server in place of
 * the one on the PATH, updated it, the user set another command…), so the new one serves their
 * documents; those that are gone or turned off are left to `consider`.
 */
async function restartMoved(): Promise<void> {
  const servers = useLsp.getState().servers ?? [];
  const moved = [...clients].filter(([, c]) => {
    const now = servers.find((s) => s.id === c.server.id);
    return !!now && now.enabled && now.path !== null && startsDifferently(c.server, now);
  });
  await Promise.all(moved.map(([key]) => restartServer(key)));
}

/**
 * Once a server for document `uri` is installed (Termwire's own install, from its status line):
 * start it there, asking to trust the folder first if needed. `false` forgets the request.
 */
export function startWhenInstalled(uri: string, on = true): void {
  if (on) startAfterInstall.add(uri);
  else startAfterInstall.delete(uri);
}

function serverFor(languageId: string): LspServerInfo | undefined {
  return (useLsp.getState().servers ?? []).find(
    (s) => s.enabled && s.path !== null && s.languages.includes(languageId),
  );
}

/** The editor tab folder (on this device) that holds `path`, the deepest one. */
function tabRootOf(path: string): string | null {
  let best: string | null = null;
  for (const t of useApp.getState().tabs) {
    if (t.kind !== 'editor' || t.root?.source.type !== 'local') continue;
    if (isSameOrInside(t.root.path, path) && (!best || t.root.path.length > best.length))
      best = t.root.path;
  }
  return best;
}

/** The home folder on this device (asked once). */
let homeDir: Promise<string | null> | null = null;
function localHome(): Promise<string | null> {
  homeDir ??= commands
    .fsList({ type: 'local' }, null)
    .then((l) => l.path)
    .catch(() => {
      homeDir = null;
      return null;
    });
  return homeDir;
}

/**
 * What was read of the folders above files and their manifests, for a few seconds: a rename
 * opens many files of one project at once, and each looks for its project folder.
 */
const READ_MS = 5_000;
const recentReads = new Map<string, { at: number; value: Promise<unknown> }>();
function readRecent<T>(key: string, read: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const hit = recentReads.get(key);
  if (hit && now - hit.at < READ_MS) return hit.value as Promise<T>;
  for (const [k, v] of recentReads) if (now - v.at >= READ_MS) recentReads.delete(k);
  const value = read();
  recentReads.set(key, { at: now, value });
  return value;
}

/** Manifests longer than this are not read for their workspace (bytes). */
const MANIFEST_BYTES = 256 * 1024;

/** The project folder of `path` for `languageId`. */
async function projectRoot(path: string, languageId: string): Promise<string> {
  const local = { type: 'local' } as const;
  return findProjectRoot(
    path,
    languageId,
    { tab: tabRootOf(path), home: await localHome() },
    {
      list: (dir) =>
        readRecent(`list\n${dir}`, async () => {
          const listing = await commands.fsList(local, dir).catch(() => null);
          return listing?.entries.map((e) => e.name) ?? [];
        }),
      read: (file) =>
        readRecent(`read\n${file}`, async () => {
          const f = await commands.fsReadText(local, file, MANIFEST_BYTES).catch(() => null);
          return f?.text ?? null;
        }),
    },
  );
}

function trustedIn(prefs: LspPrefs, root: string): boolean {
  return prefs.trusted.some((t) => isSameOrInside(t, root));
}

/** Starts serving `model` if a server for its language is installed. */
async function consider(model: editor.ITextModel): Promise<void> {
  const m = monacoRef;
  if (!m || model.isDisposed() || model.uri.scheme !== 'file') return;
  const uriKey = model.uri.toString();
  const server = serverFor(model.getLanguageId());
  const current = useLsp.getState().byUri[uriKey];
  if (current) {
    const c = clients.get(current);
    if (server && c?.server.id === server.id) return;
    detach(model);
  }
  if (!server) return;
  const path = localPathOf(model.uri);
  const root = await projectRoot(path, model.getLanguageId());
  if (model.isDisposed()) return;
  const key = keyOf(server.id, root);
  useLsp.setState((s) => ({ byUri: { ...s.byUri, [uriKey]: key } }));
  const existing = clients.get(key);
  if (existing) {
    clearIdle(key);
    existing.attach(model);
    return;
  }
  const prefs = await loadPrefs();
  // (A model closed meanwhile has been detached already: it starts nothing.)
  if (model.isDisposed()) return;
  const justInstalled = startAfterInstall.delete(uriKey);
  if (!trustedIn(prefs, root)) {
    setState(key, { serverId: server.id, name: server.name, root, status: 'untrusted' });
    if (justInstalled) {
      // The user asked for this server a moment ago: ask about the folder right away.
      offered.add(key);
      void trustAndStart(key);
    } else offer(key, server, root);
    return;
  }
  await startClient(key, server, root);
  if (!model.isDisposed()) clients.get(key)?.attach(model);
}

/** Offers to start a server in a folder that is not trusted yet (once per run). */
function offer(key: string, server: LspServerInfo, root: string): void {
  if (offered.has(key)) return;
  offered.add(key);
  toast(i18n.t('lsp.offer', { server: server.name }), {
    description: root,
    duration: 12_000,
    action: { label: i18n.t('lsp.start'), onClick: () => void trustAndStart(key) },
  });
}

/** Asks to trust the folder of server state `key`, then starts the server there. */
export async function trustAndStart(key: string): Promise<void> {
  const st = useLsp.getState().states[key];
  const server = (useLsp.getState().servers ?? []).find((s) => s.id === st?.serverId);
  if (!st || !server) return;
  const ok = await askConfirm({
    title: i18n.t('lsp.trustTitle', { server: server.name }),
    description: i18n.t('lsp.trustBody', { folder: st.root }),
    confirm: i18n.t('lsp.trustConfirm'),
  });
  if (!ok) return;
  const prefs = await loadPrefs();
  if (!trustedIn(prefs, st.root))
    await savePrefs({ ...prefs, trusted: [...prefs.trusted, st.root] });
  await startClient(key, server, st.root);
  const m = monacoRef;
  if (!m) return;
  for (const [uri, k] of Object.entries(useLsp.getState().byUri)) {
    if (k !== key) continue;
    const model = m.editor.getModel(m.Uri.parse(uri));
    if (model) clients.get(key)?.attach(model);
  }
}

async function startClient(key: string, server: LspServerInfo, root: string): Promise<void> {
  const m = monacoRef;
  if (!m || clients.has(key)) return;
  const client = new LanguageClient(server, root, m, {
    onStatus: (status, message) => {
      // A client that was replaced (stopped, then started again) speaks for its key no more.
      if (clients.has(key) && clients.get(key) !== client) return;
      setState(key, {
        serverId: server.id,
        name: server.name,
        root,
        status,
        ...(message ? { message } : {}),
      });
      updateTypeScriptDefaults();
      if (status === 'error' || status === 'stopped') clients.delete(key);
    },
    onProgress: (progress) =>
      setState(key, { serverId: server.id, name: server.name, root, progress }),
    onMessage: (type, message) => {
      if (type === 1) toast.error(`${server.name}: ${message}`);
      else if (type === 2) toast.warning(`${server.name}: ${message}`);
    },
    openFile: (path, line, column) => {
      openInEditor({
        source: { type: 'local' },
        path,
        ...(line ? { line } : {}),
        ...(column ? { column } : {}),
      });
    },
    applyEdit: (edit) => applyWorkspaceEdit(edit),
    ensureModels: async (uris) => {
      await ensureModels(uris);
      showEdited(uris);
    },
    contentChanged: (uri) => void refreshServerDocument(client, uri),
  });
  clients.set(key, client);
  setState(key, { serverId: server.id, name: server.name, root, status: 'starting' });
  try {
    await client.start();
  } catch (e) {
    if (clients.get(key) === client) clients.delete(key);
    toast.error(
      i18n.t('lsp.failed', {
        server: server.name,
        error: errorMessage(e),
      }),
    );
  }
}

function clearIdle(key: string): void {
  const t = idleTimers.get(key);
  if (t) clearTimeout(t);
  idleTimers.delete(key);
}

function detach(model: editor.ITextModel): void {
  const uriKey = model.uri.toString();
  const key = useLsp.getState().byUri[uriKey];
  if (!key) return;
  useLsp.setState((s) => ({ byUri: without(s.byUri, uriKey) }));
  const client = clients.get(key);
  if (!client) return;
  client.detach(model);
  if (client.documentCount === 0) {
    clearIdle(key);
    idleTimers.set(
      key,
      setTimeout(() => {
        idleTimers.delete(key);
        if (client.documentCount === 0) void stopServer(key);
      }, IDLE_MS),
    );
  }
}

/** Stops the server of state `key`. */
export async function stopServer(key: string): Promise<void> {
  const c = clients.get(key);
  clients.delete(key);
  clearIdle(key);
  await c?.dispose();
}

/** Restarts the server of state `key`. */
export async function restartServer(key: string): Promise<void> {
  const st = useLsp.getState().states[key];
  const server = (useLsp.getState().servers ?? []).find((s) => s.id === st?.serverId);
  if (!st || !server) return;
  await stopServer(key);
  await startClient(key, server, st.root);
  const m = monacoRef;
  if (!m) return;
  for (const [uri, k] of Object.entries(useLsp.getState().byUri)) {
    const model = k === key ? m.editor.getModel(m.Uri.parse(uri)) : null;
    if (model) clients.get(key)?.attach(model);
  }
}

/** The server log of state `key` (stderr and log messages). */
export function serverLog(key: string): string[] {
  return clients.get(key)?.conn.log ?? [];
}

/**
 * The document symbols of `model` from its language server, or `null` when none serves it (or
 * the server has no outline).
 */
export async function lspDocumentSymbols(
  model: editor.ITextModel,
): Promise<(L.DocumentSymbol | L.SymbolInformation)[] | null> {
  const key = useLsp.getState().byUri[model.uri.toString()];
  const client = key ? clients.get(key) : undefined;
  if (!client?.caps.documentSymbolProvider || !client.conn.running) return null;
  try {
    return (
      (await client.conn.request<(L.DocumentSymbol | L.SymbolInformation)[] | null>(
        'textDocument/documentSymbol',
        { textDocument: { uri: model.uri.toString() } },
      )) ?? []
    );
  } catch {
    return null;
  }
}

/** The language server client that serves `model` (running), if any. */
export function clientFor(model: editor.ITextModel): LanguageClient | null {
  const key = useLsp.getState().byUri[model.uri.toString()];
  const client = key ? clients.get(key) : undefined;
  return client?.ready && client.handles(model) ? client : null;
}

/** The key of a running client (its server and folder). */
function keyOfClient(client: LanguageClient): string | null {
  for (const [key, c] of clients) if (c === client) return key;
  return null;
}

/**
 * The language of a file named `name` inside a library, with `text`: by its name, else (a
 * class file, decompiled) by its text, else the language of `fallback`.
 */
async function libraryLanguage(name: string, text: string, fallback: string): Promise<string> {
  if (isClassFile(name)) return decompiledLanguage(text, fallback);
  const language = await languageOfText(name, text);
  return language === 'plaintext' ? fallback : language;
}

/**
 * Opens document `uri` that language server `client` serves itself (a source or decompiled
 * class in a library: `jar:…`, `jrt:…`), read-only, at `at` (1-based) when given. Its server
 * keeps serving it, so its symbols lead on (to other library files, or back to the project).
 * Resolves `false` when the server has no such document.
 */
export async function openServerDocument(
  client: LanguageClient,
  uri: Uri,
  at?: { line: number; column: number },
): Promise<boolean> {
  const key = keyOfClient(client);
  if (!key) return false;
  let id = libraryDocOf(uri.toString());
  if (!id) {
    const text = await client.documentContent(serverUriOf(uri)).catch(() => null);
    if (text === null) return false;
    const name = libraryFileName(uri.path);
    const language = await libraryLanguage(name, text, client.server.languages[0] ?? 'plaintext');
    id = await libraryDoc(uri.toString(), name, text, language);
  }
  const model = modelOf(id);
  if (model && !client.handles(model)) {
    useLsp.setState((s) => ({ byUri: { ...s.byUri, [model.uri.toString()]: key } }));
    client.attach(model);
  }
  openDoc(id, null);
  if (at) revealAt(id, at.line, at.column);
  return true;
}

/** Shows server document `uri` again with the text its server has now. */
async function refreshServerDocument(client: LanguageClient, uri: string): Promise<void> {
  const m = monacoRef;
  const id = m ? libraryDocOf(m.Uri.parse(uri).toString()) : null;
  if (!id) return;
  const text = await client.documentContent(uri).catch(() => null);
  if (text !== null) refillLibraryDoc(id, text);
}

/**
 * Tells the running servers of the folders `uris` (files) are in that they changed on disk
 * without the editor (a refactoring wrote files that are not open).
 */
export function notifyFilesChanged(uris: readonly string[]): void {
  const m = monacoRef;
  if (!m || uris.length === 0) return;
  for (const client of clients.values()) {
    const root = m.Uri.file(client.root).toString().replace(/\/?$/, '/');
    client.filesChanged(uris.filter((u) => m.Uri.parse(u).toString().startsWith(root)));
  }
}

/** Tells servers that a document was saved. */
export function notifySaved(model: editor.ITextModel): void {
  const key = useLsp.getState().byUri[model.uri.toString()];
  if (key) clients.get(key)?.didSave(model);
}

/**
 * Opens the local files of `uris` that have no model yet, and waits for them. Documents it
 * opened that did not load are let go again. Resolves the documents it opened.
 */
async function ensureModels(uris: Uri[]): Promise<string[]> {
  const ids: string[] = [];
  for (const uri of uris) {
    if (uri.scheme !== 'file' || monacoRef?.editor.getModel(uri)) continue;
    const ref = { source: { type: 'local' as const }, path: localPathOf(uri) };
    const known = Boolean(useEditor.getState().docs[docKey(ref)]);
    const id = ensureDoc(ref, 'text');
    // (Restored tabs are read once they are shown.)
    ensureLoaded(id);
    if (!known) ids.push(id);
  }
  for (let i = 0; i < 200 && ids.some((id) => !modelOf(id)); i++) {
    if (ids.every((id) => useEditor.getState().docs[id]?.state === 'error' || modelOf(id))) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  collect(ids.filter((id) => !modelOf(id)));
  return ids.filter((id) => modelOf(id));
}

/**
 * Shows the documents of `uris` that are in no editor pane yet, in the background: a server's
 * edits change them, and changes need a tab to be saved (or discarded) from.
 */
function showEdited(uris: Uri[]): void {
  const open = openDocIds();
  for (const uri of uris) {
    const id = docOfUri(uri);
    const ref = id ? useEditor.getState().docs[id]?.ref : null;
    if (id && ref && !open.has(id)) {
      open.add(id);
      openInEditor({ ...ref, background: true });
    }
  }
}

/** Applies a workspace edit from a server (opening the files it changes). */
async function applyWorkspaceEdit(edit: L.WorkspaceEdit): Promise<boolean> {
  const m = monacoRef;
  if (!m) return false;
  const we = toWorkspaceEdit(m, edit);
  const edits = we.edits.filter(
    (e): e is Extract<typeof e, { textEdit: unknown }> => 'textEdit' in e,
  );
  const opened = await ensureModels(edits.map((e) => e.resource));
  const byModel = new Map<editor.ITextModel, typeof edits>();
  for (const e of edits) {
    const model = m.editor.getModel(e.resource);
    if (!model) {
      // Nothing is changed: the files read for it are not needed.
      collect(opened);
      return false;
    }
    byModel.set(model, [...(byModel.get(model) ?? []), e]);
  }
  for (const [model, list] of byModel) {
    model.pushEditOperations(
      [],
      list.map((e) => ({ range: e.textEdit.range, text: e.textEdit.text })),
      () => null,
    );
    const id = docOfUri(model.uri);
    if (id) {
      const doc = useEditor.getState().docs[id];
      if (doc?.ref) openInEditor({ ...doc.ref, background: true });
    }
  }
  return true;
}

/** Monaco's own TypeScript features step aside while a TypeScript server runs. */
function updateTypeScriptDefaults(): void {
  const m = monacoRef;
  if (!m) return;
  const running = [...clients.values()].some(
    (c) =>
      c.status === 'running' &&
      c.server.languages.some((l) => l === 'typescript' || l === 'javascript'),
  );
  if (running === tsOff) return;
  tsOff = running;
  const mode = {
    completionItems: !running,
    hovers: !running,
    documentSymbols: !running,
    definitions: !running,
    references: !running,
    documentHighlights: !running,
    rename: !running,
    diagnostics: !running,
    documentRangeFormattingEdits: !running,
    signatureHelp: !running,
    onTypeFormattingEdits: !running,
    codeActions: !running,
    inlayHints: !running,
  };
  const ts = (
    m as unknown as { typescript?: { typescriptDefaults: Defaults; javascriptDefaults: Defaults } }
  ).typescript;
  ts?.typescriptDefaults.setModeConfiguration(mode);
  ts?.javascriptDefaults.setModeConfiguration(mode);
}

interface Defaults {
  setModeConfiguration: (m: Record<string, boolean>) => void;
}

/**
 * Diagnostics the editor's own TypeScript service gets wrong: it sees only the open files, not
 * the project (`tsconfig.json` paths such as `@/…`, `node_modules`), so every import of a file
 * that is not open would be "Cannot find module". The language server, once enabled, knows the
 * project and reports them where they are real.
 */
export const BUILTIN_TS_IGNORED = [
  2307, // Cannot find module '…' or its corresponding type declarations.
  2792, // Cannot find module '…'. Did you mean to set the 'moduleResolution' option…
  7016, // Could not find a declaration file for module '…'.
  2875, // This JSX tag requires the module path '…/jsx-runtime' to exist.
];

/** Sets up the editor's own TypeScript service for code as projects write it today. */
function configureBuiltinTypeScript(monaco: MonacoApi): void {
  const ts = (
    monaco as unknown as {
      typescript?: { typescriptDefaults: TsDefaults; javascriptDefaults: TsDefaults };
    }
  ).typescript;
  for (const d of [ts?.typescriptDefaults, ts?.javascriptDefaults]) {
    if (!d) continue;
    d.setCompilerOptions({
      ...d.getCompilerOptions(),
      target: 99, // ESNext
      module: 99, // ESNext
      moduleResolution: 100, // Bundler
      jsx: 4, // react-jsx
      allowJs: true,
      allowNonTsExtensions: true,
      esModuleInterop: true,
      isolatedModules: true,
    });
    const diagnostics = d.getDiagnosticsOptions();
    d.setDiagnosticsOptions({
      ...diagnostics,
      diagnosticCodesToIgnore: [
        ...new Set([...(diagnostics.diagnosticCodesToIgnore ?? []), ...BUILTIN_TS_IGNORED]),
      ],
    });
  }
}

interface TsDefaults {
  getCompilerOptions: () => Record<string, unknown>;
  setCompilerOptions: (o: Record<string, unknown>) => void;
  getDiagnosticsOptions: () => { diagnosticCodesToIgnore?: number[] };
  setDiagnosticsOptions: (o: Record<string, unknown>) => void;
}

/** Starts watching models (once Monaco is loaded). */
export function startLsp(monaco: MonacoApi): void {
  if (monacoRef) return;
  monacoRef = monaco;
  initKinds(monaco);
  configureBuiltinTypeScript(monaco);
  // Definitions in files that are not open: open them in the editor (the mock core's servers
  // answer nothing that leads there).
  if (!isMockIpc())
    watching.push(
      monaco.editor.registerEditorOpener({
        openCodeEditor: async (source, resource, selection) => {
          const pos =
            selection && 'startLineNumber' in selection
              ? { line: selection.startLineNumber, column: selection.startColumn }
              : selection && 'lineNumber' in selection
                ? { line: selection.lineNumber, column: selection.column }
                : undefined;
          if (resource.scheme !== 'file') {
            // A library's source or class, from the server of the file it was asked from.
            const from = source.getModel();
            const client = from ? clientFor(from) : null;
            if (!client?.contentSchemes.includes(resource.scheme)) return false;
            return openServerDocument(client, resource, pos);
          }
          openInEditor({
            source: { type: 'local' },
            path: localPathOf(resource),
            ...(pos ? { line: pos.line, column: pos.column } : {}),
          });
          return true;
        },
      }),
    );
  const watch = (model: editor.ITextModel) => {
    void consider(model);
    watching.push(model.onDidChangeLanguage(() => void consider(model)));
  };
  watching.push(monaco.editor.onDidCreateModel(watch));
  watching.push(monaco.editor.onWillDisposeModel((model) => detach(model)));
  watching.push(onDocSaved(notifySaved));
  void refreshServers().then(() => {
    for (const model of monaco.editor.getModels()) watch(model);
  });
}

/** Stops every server and forgets the state (vault lock). */
export function resetLsp(): void {
  for (const key of [...clients.keys()]) void stopServer(key);
  for (const t of idleTimers.values()) clearTimeout(t);
  idleTimers.clear();
  offered.clear();
  useLsp.setState({ states: {}, byUri: {} });
}
