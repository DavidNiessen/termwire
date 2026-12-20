// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A language server client for one server in one folder. It syncs only the documents of its
 * languages under its folder (by `file:` URI) and answers Monaco's providers for them:
 * completion, hover, signature help, definition/declaration/type definition/implementation,
 * references, highlights, symbols, rename, formatting, code actions, inlay hints; diagnostics
 * become markers. Positions are UTF-16 based on both sides.
 *
 * It also knows when the server is still busy getting ready (importing the project, indexing:
 * its work-done progress), when answers about other files are not complete yet; serves the
 * documents the server keeps itself (library sources, `jar:` and `jrt:`); streams references as
 * the server finds them; and tells the server about files changed on disk.
 */
import type { CancellationToken, editor, IDisposable, languages, Uri } from 'monaco-editor';

import type { LspServerInfo } from '@/lib/ipc';

import { localPathOf } from '../fileUri';
import type { MonacoApi } from '../monaco/loader';
import { Connection, LONG_TIMEOUT_MS } from './connection';
import type * as L from './types';
import { errorMessage } from '@/lib/ipc';

/** LSP language ids for Monaco's where they differ. */
function lspLanguage(model: editor.ITextModel): string {
  const id = model.getLanguageId();
  const path = model.uri.path.toLowerCase();
  if (id === 'typescript' && path.endsWith('.tsx')) return 'typescriptreact';
  if (id === 'javascript' && path.endsWith('.jsx')) return 'javascriptreact';
  if (id === 'shell') return 'shellscript';
  return id;
}

export type ClientStatus = 'starting' | 'running' | 'stopped' | 'error';

export interface ClientEvents {
  onStatus: (status: ClientStatus, message?: string) => void;
  onProgress: (title: string | null) => void;
  onMessage: (type: number, message: string) => void;
  /** Opens a file at a position (show document, go to a file that is not open). */
  openFile: (path: string, line?: number, column?: number) => void;
  /** Applies a workspace edit (files that are not open are opened first). */
  applyEdit: (edit: L.WorkspaceEdit) => Promise<boolean>;
  /** The server's document `uri` (a library source) changed: show it again. */
  contentChanged: (uri: string) => void;
  /** Loads the files of `uris` that are not open (Monaco only edits models that exist). */
  ensureModels: (uris: Uri[]) => Promise<void>;
}

let execCommandRegistered = false;
const clientsById = new Map<string, LanguageClient>();
let nextClient = 1;

export class LanguageClient {
  readonly id = `lsp${String(nextClient++)}`;
  readonly conn = new Connection();
  caps: L.ServerCapabilities = {};
  status: ClientStatus = 'starting';
  private readonly docs = new Map<string, editor.ITextModel>();
  private readonly subs = new Map<string, IDisposable>();
  private readonly providers: IDisposable[] = [];
  private readonly progress = new Map<string | number, string>();
  /** The server's diagnostics per document (sent back with code action requests). */
  private readonly diagnostics = new Map<string, L.Diagnostic[]>();
  /** Where the partial results of streaming requests go, by their token. */
  private readonly partials = new Map<string, (value: unknown) => void>();
  /** The server imports its project now (IntelliJ's servers say so besides their progress). */
  private importing = false;
  /** Called once the server is no longer busy (see `whenIdle`). */
  private readonly idleWaiters = new Set<(idle: boolean) => void>();
  private nextToken = 1;
  private readonly owner: string;

  constructor(
    readonly server: LspServerInfo,
    readonly root: string,
    private readonly monaco: MonacoApi,
    private readonly events: ClientEvents,
  ) {
    this.owner = `lsp:${server.id}:${root}`;
    clientsById.set(this.id, this);
  }

  // --- Lifecycle ------------------------------------------------------------------------------

  async start(): Promise<void> {
    const c = this.conn;
    c.onExit = (code) => {
      // Stopped on purpose: `dispose` has cleaned up already (and the markers of a server
      // started in its place, which has the same owner, are not this one's to clear).
      if (this.status === 'stopped') return;
      this.setStatus('error', code === null ? undefined : `exit code ${String(code)}`);
      this.clearMarkers();
      this.settleWaiters(false);
    };
    this.registerHandlers();
    try {
      await c.start(this.server.id, this.root);
      const rootUri = this.monaco.Uri.file(this.root).toString();
      const result = await c.request<{ capabilities: L.ServerCapabilities }>('initialize', {
        processId: null,
        clientInfo: { name: 'Termwire' },
        locale: navigator.language,
        rootPath: this.root,
        rootUri,
        workspaceFolders: [{ uri: rootUri, name: this.root.split(/[\\/]/).pop() ?? this.root }],
        capabilities: CLIENT_CAPABILITIES,
      });
      this.caps = result.capabilities;
      c.notify('initialized', {});
      this.registerProviders();
      this.setStatus('running');
      for (const m of this.docs.values()) this.open(m);
    } catch (e) {
      this.setStatus('error', errorMessage(e));
      c.stop();
      throw e;
    }
  }

  private setStatus(s: ClientStatus, message?: string): void {
    this.status = s;
    this.events.onStatus(s, message);
  }

  async dispose(): Promise<void> {
    const wasRunning = this.status === 'running';
    this.status = 'stopped';
    for (const s of this.subs.values()) s.dispose();
    this.subs.clear();
    for (const p of this.providers) p.dispose();
    this.providers.length = 0;
    this.clearMarkers();
    this.docs.clear();
    this.settleWaiters(false);
    clientsById.delete(this.id);
    if (wasRunning && this.conn.running) {
      await Promise.race([
        this.conn.request('shutdown', null).catch(() => undefined),
        new Promise((r) => setTimeout(r, 2000)),
      ]);
      this.conn.notify('exit', null);
    }
    this.conn.stop();
    this.events.onStatus('stopped');
  }

  private clearMarkers(): void {
    for (const m of this.docs.values())
      if (!m.isDisposed()) this.monaco.editor.setModelMarkers(m, this.owner, []);
  }

  // --- Documents ------------------------------------------------------------------------------

  /** Documents this client syncs. */
  get documentCount(): number {
    return this.docs.size;
  }

  handles(model: editor.ITextModel): boolean {
    return this.docs.has(model.uri.toString());
  }

  attach(model: editor.ITextModel): void {
    const key = model.uri.toString();
    if (model.isDisposed() || this.status === 'stopped' || this.docs.has(key)) return;
    this.docs.set(key, model);
    if (this.status === 'running') this.open(model);
  }

  private syncKind(): number {
    const s = this.caps.textDocumentSync;
    if (typeof s === 'number') return s;
    return s?.change ?? 0;
  }

  private open(model: editor.ITextModel): void {
    const key = model.uri.toString();
    this.subs.get(key)?.dispose();
    this.subs.delete(key);
    if (model.isDisposed()) {
      // Closed before the server was ready: nothing to sync.
      if (this.docs.get(key) === model) this.docs.delete(key);
      return;
    }
    this.conn.notify('textDocument/didOpen', {
      textDocument: {
        uri: serverUri(model.uri),
        languageId: lspLanguage(model),
        version: model.getVersionId(),
        text: model.getValue(),
      },
    });
    this.subs.set(
      key,
      model.onDidChangeContent((e) => {
        const kind = this.syncKind();
        if (kind === 0) return;
        const contentChanges =
          kind === 2
            ? e.changes.map((c) => ({
                range: toRange(c.range),
                rangeLength: c.rangeLength,
                text: c.text,
              }))
            : [{ text: model.getValue() }];
        this.conn.notify('textDocument/didChange', {
          textDocument: { uri: serverUri(model.uri), version: model.getVersionId() },
          contentChanges,
        });
      }),
    );
  }

  detach(model: editor.ITextModel): void {
    const key = model.uri.toString();
    if (!this.docs.delete(key)) return;
    this.subs.get(key)?.dispose();
    this.subs.delete(key);
    if (!model.isDisposed()) this.monaco.editor.setModelMarkers(model, this.owner, []);
    if (this.status === 'running')
      this.conn.notify('textDocument/didClose', { textDocument: { uri: serverUri(model.uri) } });
  }

  didSave(model: editor.ITextModel): void {
    if (this.status !== 'running' || !this.handles(model)) return;
    const s = this.caps.textDocumentSync;
    const save = typeof s === 'object' ? s.save : undefined;
    if (!save) return;
    const includeText = typeof save === 'object' && save.includeText === true;
    this.conn.notify('textDocument/didSave', {
      textDocument: { uri: serverUri(model.uri) },
      ...(includeText ? { text: model.getValue() } : {}),
    });
  }

  // --- Server requests and notifications ------------------------------------------------------

  private registerHandlers(): void {
    const c = this.conn;
    c.onRequest('workspace/configuration', (p) =>
      ((p as { items?: unknown[] }).items ?? []).map(() => null),
    );
    c.onRequest('client/registerCapability', () => null);
    c.onRequest('client/unregisterCapability', () => null);
    c.onRequest('window/workDoneProgress/create', () => null);
    c.onRequest('window/showMessageRequest', (p) => {
      const { type, message } = p as { type: number; message: string };
      this.events.onMessage(type, message);
      return null;
    });
    c.onRequest('workspace/workspaceFolders', () => {
      const uri = this.monaco.Uri.file(this.root).toString();
      return [{ uri, name: this.root.split(/[\\/]/).pop() ?? this.root }];
    });
    c.onRequest('workspace/textDocumentContent/refresh', (p) => {
      this.events.contentChanged((p as { uri: string }).uri);
      return null;
    });
    c.onRequest('workspace/applyEdit', async (p) => ({
      applied: await this.events.applyEdit((p as { edit: L.WorkspaceEdit }).edit),
    }));
    c.onRequest('window/showDocument', (p) => {
      const { uri, selection } = p as { uri: string; selection?: L.Range };
      const parsed = this.monaco.Uri.parse(uri);
      if (parsed.scheme !== 'file') return { success: false };
      this.events.openFile(
        localPathOf(parsed),
        (selection?.start.line ?? 0) + 1,
        (selection?.start.character ?? 0) + 1,
      );
      return { success: true };
    });
    c.onNotification('textDocument/publishDiagnostics', (p) => {
      const { uri, diagnostics } = p as { uri: string; diagnostics: L.Diagnostic[] };
      const model = this.monaco.editor.getModel(this.monaco.Uri.parse(uri));
      if (!model || !this.handles(model)) return;
      this.diagnostics.set(model.uri.toString(), diagnostics);
      this.monaco.editor.setModelMarkers(
        model,
        this.owner,
        diagnostics.map((d) => this.toMarker(d)),
      );
    });
    c.onNotification('window/showMessage', (p) => {
      const { type, message } = p as { type: number; message: string };
      this.events.onMessage(type, message);
    });
    c.onNotification('window/logMessage', (p) => {
      this.conn.log.push((p as { message: string }).message);
    });
    // IntelliJ's servers (Kotlin) report the import of the project's build apart from progress.
    c.onNotification('intellij/workspaceImportState', (p) => {
      this.importing = (p as { phase?: string }).phase !== 'FINISHED';
      this.checkIdle();
    });
    c.onNotification('$/progress', (p) => {
      const partial = this.partials.get(String((p as { token: string | number }).token));
      if (partial) {
        partial((p as { value: unknown }).value);
        return;
      }
      const { token, value } = p as {
        token: string | number;
        value: {
          kind: 'begin' | 'report' | 'end';
          title?: string;
          message?: string;
          percentage?: number;
        };
      };
      if (value.kind === 'end') this.progress.delete(token);
      else {
        const prev = this.progress.get(token) ?? '';
        const title = value.title ?? prev.split(' · ')[0] ?? '';
        const detail = [
          value.message,
          value.percentage !== undefined ? `${String(value.percentage)}%` : '',
        ]
          .filter(Boolean)
          .join(' ');
        this.progress.set(token, detail ? `${title} · ${detail}` : title);
      }
      this.events.onProgress([...this.progress.values()].pop() ?? null);
      this.checkIdle();
    });
  }

  private toMarker(d: L.Diagnostic): editor.IMarkerData {
    const S = this.monaco.MarkerSeverity;
    const sev =
      d.severity === 1
        ? S.Error
        : d.severity === 2
          ? S.Warning
          : d.severity === 3
            ? S.Info
            : S.Hint;
    const tags = (d.tags ?? []).map((t) =>
      t === 1 ? this.monaco.MarkerTag.Unnecessary : this.monaco.MarkerTag.Deprecated,
    );
    return {
      severity: sev,
      message: d.message,
      source: d.source ?? this.server.name,
      code: d.code === undefined ? undefined : String(d.code),
      startLineNumber: d.range.start.line + 1,
      startColumn: d.range.start.character + 1,
      endLineNumber: d.range.end.line + 1,
      endColumn: d.range.end.character + 1,
      tags,
    };
  }

  // --- Providers ------------------------------------------------------------------------------

  private params(model: editor.ITextModel, pos: { lineNumber: number; column: number }) {
    return { textDocument: { uri: serverUri(model.uri) }, position: toPosition(pos) };
  }

  private registerProviders(): void {
    const m = this.monaco;
    const L_ = m.languages;
    const caps = this.caps;
    const add = (d: IDisposable) => this.providers.push(d);
    const mine = (model: editor.ITextModel) => this.status === 'running' && this.handles(model);

    for (const lang of this.server.languages) {
      if (caps.completionProvider) {
        const triggers = caps.completionProvider.triggerCharacters ?? [];
        add(
          L_.registerCompletionItemProvider(lang, {
            triggerCharacters: triggers,
            provideCompletionItems: async (model, pos, ctx, token) => {
              if (!mine(model)) return undefined;
              const res = await this.conn.request<L.CompletionList | L.CompletionItem[] | null>(
                'textDocument/completion',
                {
                  ...this.params(model, pos),
                  context: {
                    triggerKind: ctx.triggerKind + 1,
                    ...(ctx.triggerCharacter ? { triggerCharacter: ctx.triggerCharacter } : {}),
                  },
                },
                token,
              );
              if (!res) return undefined;
              const items = Array.isArray(res) ? res : res.items;
              const word = model.getWordUntilPosition(pos);
              const fallback = new m.Range(
                pos.lineNumber,
                word.startColumn,
                pos.lineNumber,
                pos.column,
              );
              return {
                incomplete: !Array.isArray(res) && res.isIncomplete,
                suggestions: items.map((it) => this.toCompletion(it, fallback)),
              };
            },
            ...(caps.completionProvider.resolveProvider
              ? {
                  resolveCompletionItem: async (item, token) => {
                    const original = completionOriginals.get(item);
                    if (!original) return item;
                    const r = await this.conn.request<L.CompletionItem>(
                      'completionItem/resolve',
                      original,
                      token,
                    );
                    const doc = r.documentation ?? original.documentation;
                    return {
                      ...item,
                      detail: r.detail ?? item.detail,
                      ...(doc ? { documentation: toMarkdown(doc) } : {}),
                      additionalTextEdits:
                        r.additionalTextEdits?.map(toEdit) ?? item.additionalTextEdits,
                    };
                  },
                }
              : {}),
          }),
        );
      }
      if (caps.hoverProvider) {
        add(
          L_.registerHoverProvider(lang, {
            provideHover: async (model, pos, token) => {
              if (!mine(model)) return undefined;
              const h = await this.conn.request<L.Hover | null>(
                'textDocument/hover',
                this.params(model, pos),
                token,
              );
              if (!h) return undefined;
              const contents = (Array.isArray(h.contents) ? h.contents : [h.contents]).map(
                toMarkdown,
              );
              return { contents, ...(h.range ? { range: toMonacoRange(m, h.range) } : {}) };
            },
          }),
        );
      }
      if (caps.signatureHelpProvider) {
        add(
          L_.registerSignatureHelpProvider(lang, {
            signatureHelpTriggerCharacters: caps.signatureHelpProvider.triggerCharacters ?? [
              '(',
              ',',
            ],
            signatureHelpRetriggerCharacters: caps.signatureHelpProvider.retriggerCharacters ?? [],
            provideSignatureHelp: async (model, pos, token) => {
              if (!mine(model)) return undefined;
              const s = await this.conn.request<L.SignatureHelp | null>(
                'textDocument/signatureHelp',
                this.params(model, pos),
                token,
              );
              if (!s || s.signatures.length === 0) return undefined;
              return {
                value: {
                  signatures: s.signatures.map((sig) => ({
                    label: sig.label,
                    ...(sig.documentation ? { documentation: toMarkdown(sig.documentation) } : {}),
                    parameters: (sig.parameters ?? []).map((p) => ({
                      label: p.label,
                      ...(p.documentation ? { documentation: toMarkdown(p.documentation) } : {}),
                    })),
                  })),
                  activeSignature: s.activeSignature ?? 0,
                  activeParameter: s.activeParameter ?? 0,
                },
                dispose: () => undefined,
              };
            },
          }),
        );
      }
      const locations =
        (method: string) =>
        async (
          model: editor.ITextModel,
          pos: { lineNumber: number; column: number },
          token: CancellationToken,
        ) => {
          if (!mine(model)) return undefined;
          const r = await this.conn.request<L.Location | L.Location[] | L.LocationLink[] | null>(
            method,
            this.params(model, pos),
            token,
          );
          return toLocationLinks(m, r);
        };
      if (caps.definitionProvider)
        add(
          L_.registerDefinitionProvider(lang, {
            provideDefinition: locations('textDocument/definition'),
          }),
        );
      if (caps.declarationProvider)
        add(
          L_.registerDeclarationProvider(lang, {
            provideDeclaration: locations('textDocument/declaration'),
          }),
        );
      if (caps.typeDefinitionProvider)
        add(
          L_.registerTypeDefinitionProvider(lang, {
            provideTypeDefinition: locations('textDocument/typeDefinition'),
          }),
        );
      if (caps.implementationProvider)
        add(
          L_.registerImplementationProvider(lang, {
            provideImplementation: locations('textDocument/implementation'),
          }),
        );
      if (caps.referencesProvider) {
        add(
          L_.registerReferenceProvider(lang, {
            provideReferences: async (model, pos, ctx, token) => {
              if (!mine(model)) return undefined;
              const r = await this.conn.request<L.Location[] | null>(
                'textDocument/references',
                {
                  ...this.params(model, pos),
                  context: { includeDeclaration: ctx.includeDeclaration },
                },
                token,
                LONG_TIMEOUT_MS,
              );
              return toLocations(m, r);
            },
          }),
        );
      }
      if (caps.documentHighlightProvider) {
        add(
          L_.registerDocumentHighlightProvider(lang, {
            provideDocumentHighlights: async (model, pos, token) => {
              if (!mine(model)) return undefined;
              const r = await this.conn.request<L.DocumentHighlight[] | null>(
                'textDocument/documentHighlight',
                this.params(model, pos),
                token,
              );
              return (r ?? []).map((h) => ({
                range: toMonacoRange(m, h.range),
                kind:
                  h.kind === 3
                    ? L_.DocumentHighlightKind.Write
                    : h.kind === 2
                      ? L_.DocumentHighlightKind.Read
                      : L_.DocumentHighlightKind.Text,
              }));
            },
          }),
        );
      }
      if (caps.documentSymbolProvider) {
        add(
          L_.registerDocumentSymbolProvider(lang, {
            displayName: this.server.name,
            provideDocumentSymbols: async (model, token) => {
              if (!mine(model)) return undefined;
              const r = await this.conn.request<(L.DocumentSymbol | L.SymbolInformation)[] | null>(
                'textDocument/documentSymbol',
                { textDocument: { uri: serverUri(model.uri) } },
                token,
              );
              return (r ?? []).map((s) => toSymbol(m, s));
            },
          }),
        );
      }
      if (caps.renameProvider) {
        const prepare =
          typeof caps.renameProvider === 'object' && caps.renameProvider.prepareProvider;
        add(
          L_.registerRenameProvider(lang, {
            provideRenameEdits: async (model, pos, newName, token) => {
              if (!mine(model)) return undefined;
              const r = await this.conn.request<L.WorkspaceEdit | null>(
                'textDocument/rename',
                { ...this.params(model, pos), newName },
                token,
                LONG_TIMEOUT_MS,
              );
              if (!r) return undefined;
              const edit = toWorkspaceEdit(m, r);
              await this.events.ensureModels(
                (edit.edits as languages.IWorkspaceTextEdit[]).map((e) => e.resource),
              );
              return edit;
            },
            ...(prepare
              ? {
                  resolveRenameLocation: async (model, pos, token) => {
                    const r = await this.conn.request<
                      | L.Range
                      | { range: L.Range; placeholder: string }
                      | { defaultBehavior: boolean }
                      | null
                    >('textDocument/prepareRename', this.params(model, pos), token);
                    if (!r)
                      return {
                        range: new m.Range(1, 1, 1, 1),
                        text: '',
                        rejectReason: 'This cannot be renamed.',
                      };
                    if ('defaultBehavior' in r) {
                      const w = model.getWordAtPosition(pos);
                      return {
                        range: new m.Range(
                          pos.lineNumber,
                          w?.startColumn ?? pos.column,
                          pos.lineNumber,
                          w?.endColumn ?? pos.column,
                        ),
                        text: w?.word ?? '',
                      };
                    }
                    const range = 'range' in r ? r.range : r;
                    return {
                      range: toMonacoRange(m, range),
                      text:
                        'placeholder' in r
                          ? r.placeholder
                          : model.getValueInRange(toMonacoRange(m, range)),
                    };
                  },
                }
              : {}),
          }),
        );
      }
      const formatting = (model: editor.ITextModel, options: languages.FormattingOptions) => ({
        textDocument: { uri: serverUri(model.uri) },
        options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces },
      });
      if (caps.documentFormattingProvider) {
        add(
          L_.registerDocumentFormattingEditProvider(lang, {
            displayName: this.server.name,
            provideDocumentFormattingEdits: async (model, options, token) => {
              if (!mine(model)) return undefined;
              const r = await this.conn.request<L.TextEdit[] | null>(
                'textDocument/formatting',
                formatting(model, options),
                token,
              );
              return (r ?? []).map(toEdit);
            },
          }),
        );
      }
      if (caps.documentRangeFormattingProvider) {
        add(
          L_.registerDocumentRangeFormattingEditProvider(lang, {
            displayName: this.server.name,
            provideDocumentRangeFormattingEdits: async (model, range, options, token) => {
              if (!mine(model)) return undefined;
              const r = await this.conn.request<L.TextEdit[] | null>(
                'textDocument/rangeFormatting',
                { ...formatting(model, options), range: toRange(range) },
                token,
              );
              return (r ?? []).map(toEdit);
            },
          }),
        );
      }
      if (caps.codeActionProvider) {
        add(
          L_.registerCodeActionProvider(lang, {
            provideCodeActions: async (model, range, ctx, token) => {
              if (!mine(model)) return undefined;
              // The server's own diagnostics in the range (with their data), as it sent them.
              const want = toRange(range);
              const diagnostics = (this.diagnostics.get(model.uri.toString()) ?? []).filter((d) =>
                overlaps(d.range, want),
              );
              const r = await this.conn.request<(L.CodeAction | L.Command)[] | null>(
                'textDocument/codeAction',
                {
                  textDocument: { uri: serverUri(model.uri) },
                  range: toRange(range),
                  context: {
                    diagnostics,
                    ...(ctx.only ? { only: [ctx.only] } : {}),
                    triggerKind: 1,
                  },
                },
                token,
              );
              const actions = (r ?? []).map((a) => this.toCodeAction(a));
              return { actions, dispose: () => undefined };
            },
          }),
        );
      }
      if (caps.inlayHintProvider) {
        add(
          L_.registerInlayHintsProvider(lang, {
            provideInlayHints: async (model, range, token) => {
              if (!mine(model)) return undefined;
              const r = await this.conn.request<L.InlayHint[] | null>(
                'textDocument/inlayHint',
                { textDocument: { uri: serverUri(model.uri) }, range: toRange(range) },
                token,
              );
              return {
                hints: (r ?? []).map((h) => ({
                  label:
                    typeof h.label === 'string' ? h.label : h.label.map((p) => p.value).join(''),
                  position: { lineNumber: h.position.line + 1, column: h.position.character + 1 },
                  ...(h.kind
                    ? { kind: h.kind === 1 ? L_.InlayHintKind.Type : L_.InlayHintKind.Parameter }
                    : {}),
                  ...(h.paddingLeft ? { paddingLeft: true } : {}),
                  ...(h.paddingRight ? { paddingRight: true } : {}),
                })),
                dispose: () => undefined,
              };
            },
          }),
        );
      }
    }
    if (!execCommandRegistered) {
      execCommandRegistered = true;
      m.editor.registerCommand(EXEC_COMMAND, (_accessor, clientId: string, command: L.Command) => {
        void clientsById.get(clientId)?.executeCommand(command);
      });
    }
  }

  private toCompletion(
    it: L.CompletionItem,
    fallback: InstanceType<MonacoApi['Range']>,
  ): languages.CompletionItem {
    const m = this.monaco;
    let range: languages.CompletionItem['range'] = fallback;
    let text = it.insertText ?? it.label;
    if (it.textEdit) {
      text = it.textEdit.newText;
      range =
        'range' in it.textEdit
          ? toMonacoRange(m, it.textEdit.range)
          : {
              insert: toMonacoRange(m, it.textEdit.insert),
              replace: toMonacoRange(m, it.textEdit.replace),
            };
    }
    const item: languages.CompletionItem = {
      label: it.labelDetails
        ? {
            label: it.label,
            detail: it.labelDetails.detail,
            description: it.labelDetails.description,
          }
        : it.label,
      kind: COMPLETION_KINDS[it.kind ?? 1] ?? m.languages.CompletionItemKind.Text,
      insertText: text,
      range,
      ...(it.insertTextFormat === 2
        ? { insertTextRules: m.languages.CompletionItemInsertTextRule.InsertAsSnippet }
        : {}),
      ...(it.detail ? { detail: it.detail } : {}),
      ...(it.documentation ? { documentation: toMarkdown(it.documentation) } : {}),
      ...(it.sortText ? { sortText: it.sortText } : {}),
      ...(it.filterText ? { filterText: it.filterText } : {}),
      ...(it.preselect ? { preselect: true } : {}),
      ...(it.tags?.includes(1) || it.deprecated
        ? { tags: [m.languages.CompletionItemTag.Deprecated] }
        : {}),
      ...(it.additionalTextEdits
        ? { additionalTextEdits: it.additionalTextEdits.map(toEdit) }
        : {}),
      ...(it.commitCharacters ? { commitCharacters: it.commitCharacters } : {}),
      ...(it.command
        ? {
            command: {
              id: EXEC_COMMAND,
              title: it.command.title,
              arguments: [this.id, it.command],
            },
          }
        : {}),
    };
    completionOriginals.set(item, it);
    return item;
  }

  private toCodeAction(a: L.CodeAction | L.Command): languages.CodeAction {
    if (typeof (a as L.Command).command === 'string') {
      const c = a as L.Command;
      return {
        title: c.title,
        command: { id: EXEC_COMMAND, title: c.title, arguments: [this.id, c] },
      };
    }
    const ca = a as L.CodeAction;
    return {
      title: ca.title,
      ...(ca.kind ? { kind: ca.kind } : {}),
      ...(ca.isPreferred ? { isPreferred: true } : {}),
      ...(ca.disabled ? { disabled: ca.disabled.reason } : {}),
      ...(ca.edit ? { edit: toWorkspaceEdit(this.monaco, ca.edit) } : {}),
      ...(ca.command
        ? {
            command: {
              id: EXEC_COMMAND,
              title: ca.command.title,
              arguments: [this.id, ca.command],
            },
          }
        : {}),
    };
  }

  // --- Requests for the usages view and refactoring ----------------------------------------

  /** Whether the server takes requests now. */
  get ready(): boolean {
    return this.status === 'running' && this.conn.running;
  }

  // --- Readiness ------------------------------------------------------------------------------

  /**
   * Whether the server is still getting ready: starting, importing its project or indexing (it
   * reports work in progress). Until it is done, it may know nothing about other files yet: a
   * definition or a usage elsewhere comes back empty.
   */
  get busy(): boolean {
    return this.status === 'starting' || this.importing || this.progress.size > 0;
  }

  /** What the server is busy with, as it says (`Indexing · 40%`), if it says. */
  get busyWith(): string | null {
    return [...this.progress.values()].pop() ?? null;
  }

  /**
   * Resolves `true` once the server is no longer busy (right away when it is not), `false` when
   * it stops or `signal` aborts first.
   */
  whenIdle(signal?: AbortSignal): Promise<boolean> {
    if (!this.busy) return Promise.resolve(this.ready);
    if (signal?.aborted) return Promise.resolve(false);
    return new Promise((resolve) => {
      const done = (idle: boolean) => {
        this.idleWaiters.delete(done);
        signal?.removeEventListener('abort', abort);
        resolve(idle);
      };
      const abort = () => done(false);
      signal?.addEventListener('abort', abort);
      this.idleWaiters.add(done);
    });
  }

  private checkIdle(): void {
    if (this.busy) return;
    // Servers end one task and begin the next in a moment (indexing comes in rounds): wait
    // for a quiet moment before saying it is done.
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (!this.busy) this.settleWaiters(this.ready);
    }, IDLE_QUIET_MS);
  }

  private idleTimer: ReturnType<typeof setTimeout> | undefined;

  private settleWaiters(idle: boolean): void {
    clearTimeout(this.idleTimer);
    for (const w of [...this.idleWaiters]) w(idle);
  }

  // --- Navigation -----------------------------------------------------------------------------

  /** Whether the server answers `method` (`definition`, `typeDefinition`, `implementation`…). */
  supports(method: 'definition' | 'declaration' | 'typeDefinition' | 'implementation'): boolean {
    const caps = this.caps;
    const cap =
      method === 'definition'
        ? caps.definitionProvider
        : method === 'declaration'
          ? caps.declarationProvider
          : method === 'typeDefinition'
            ? caps.typeDefinitionProvider
            : caps.implementationProvider;
    return Boolean(cap);
  }

  /**
   * Where the symbol at `pos` leads for `method` (its declaration, type or implementations), as
   * links with the span of the name at `pos` when the server gives it.
   */
  async locate(
    method: 'definition' | 'declaration' | 'typeDefinition' | 'implementation',
    model: editor.ITextModel,
    pos: { lineNumber: number; column: number },
    signal?: AbortSignal,
  ): Promise<L.LocationLink[]> {
    if (!this.supports(method)) return [];
    const r = await this.conn.request<L.Location | L.Location[] | L.LocationLink[] | null>(
      `textDocument/${method}`,
      this.params(model, pos),
      tokenOf(signal),
      // Implementations are searched for in the whole project, as usages are.
      method === 'implementation' ? LONG_TIMEOUT_MS : undefined,
    );
    return asLinks(r);
  }

  /** URI schemes of documents the server serves itself (library sources: `jar:`, `jrt:`). */
  get contentSchemes(): string[] {
    return this.caps.workspace?.textDocumentContent?.schemes ?? [];
  }

  /** The text of document `uri` that the server serves (a library source), or `null`. */
  async documentContent(uri: string): Promise<string | null> {
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(uri)?.[1]?.toLowerCase();
    if (!scheme || !this.contentSchemes.includes(scheme)) return null;
    const r = await this.conn.request<{ text: string } | null>('workspace/textDocumentContent', {
      uri,
    });
    return r?.text ?? null;
  }

  /** Files of the project changed on disk without the editor (a rename wrote them). */
  filesChanged(uris: string[], type: 1 | 2 | 3 = 2): void {
    if (!this.ready || uris.length === 0) return;
    this.conn.notify('workspace/didChangeWatchedFiles', {
      changes: uris.map((uri) => ({ uri, type })),
    });
  }

  /**
   * The places that refer to the symbol at `pos` (with its declaration when asked). With
   * `onPartial`, places come there as the server finds them (servers that stream results send
   * most of them that way; the first ones in a moment), and the result holds only those the
   * server sent at the end; without, the result holds them all.
   */
  async references(
    model: editor.ITextModel,
    pos: { lineNumber: number; column: number },
    includeDeclaration: boolean,
    onPartial?: (places: L.Location[]) => void,
    signal?: AbortSignal,
  ): Promise<L.Location[]> {
    if (!this.caps.referencesProvider) return [];
    const token = onPartial ? `refs-${this.id}-${String(this.nextToken++)}` : null;
    if (token && onPartial)
      this.partials.set(token, (v) => {
        if (Array.isArray(v)) onPartial(v as L.Location[]);
      });
    try {
      const r = await this.conn.request<L.Location[] | null>(
        'textDocument/references',
        {
          ...this.params(model, pos),
          context: { includeDeclaration },
          ...(token ? { partialResultToken: token } : {}),
        },
        tokenOf(signal),
        LONG_TIMEOUT_MS,
      );
      return r ?? [];
    } finally {
      if (token) this.partials.delete(token);
    }
  }

  /** Where the symbol at `pos` is declared (its name, for links). */
  async definitions(
    model: editor.ITextModel,
    pos: { lineNumber: number; column: number },
  ): Promise<L.Location[]> {
    const links = await this.locate('definition', model, pos);
    return links.map((l) => ({ uri: l.targetUri, range: l.targetSelectionRange }));
  }

  /**
   * What a rename at `pos` would rename: its range and name (`range` is `null` when the server
   * leaves it to the client), `null` when nothing there can be renamed, `undefined` when the
   * server cannot tell beforehand.
   */
  async prepareRename(
    model: editor.ITextModel,
    pos: { lineNumber: number; column: number },
  ): Promise<{ range: L.Range | null; name: string } | null | undefined> {
    const caps = this.caps.renameProvider;
    if (!(typeof caps === 'object' && caps.prepareProvider)) return undefined;
    const r = await this.conn.request<
      L.Range | { range: L.Range; placeholder: string } | { defaultBehavior: boolean } | null
    >('textDocument/prepareRename', this.params(model, pos));
    if (!r) return null;
    if ('defaultBehavior' in r) return { range: null, name: '' };
    if ('placeholder' in r) return { range: r.range, name: r.placeholder };
    return { range: r, name: model.getValueInRange(toMonacoRange(this.monaco, r)) };
  }

  /** The edit that renames the symbol at `pos` to `newName` everywhere. */
  async rename(
    model: editor.ITextModel,
    pos: { lineNumber: number; column: number },
    newName: string,
    signal?: AbortSignal,
  ): Promise<L.WorkspaceEdit | null> {
    return this.conn.request<L.WorkspaceEdit | null>(
      'textDocument/rename',
      { ...this.params(model, pos), newName },
      tokenOf(signal),
      LONG_TIMEOUT_MS,
    );
  }

  /** Runs a command of the server (code actions, completion items). */
  async executeCommand(command: L.Command): Promise<void> {
    const serverCommands = this.caps.executeCommandProvider?.commands ?? [];
    if (!serverCommands.includes(command.command)) return;
    await this.conn
      .request('workspace/executeCommand', {
        command: command.command,
        arguments: command.arguments ?? [],
      })
      .catch(() => undefined);
  }
}

const EXEC_COMMAND = 'termwire.lsp.executeCommand';

/** How long a server must have been without work in progress to count as ready. */
const IDLE_QUIET_MS = 400;

/** A cancellation token for `Connection.request` from an abort signal. */
function tokenOf(
  signal?: AbortSignal,
): { onCancellationRequested: (l: () => void) => unknown } | undefined {
  if (!signal) return undefined;
  return {
    onCancellationRequested: (l) => {
      if (signal.aborted) l();
      else signal.addEventListener('abort', l, { once: true });
    },
  };
}

/**
 * A document's URI as language servers know it. Monaco escapes more than servers do when it
 * writes a URI (`!` as `%21`): a library file (`jar:///a.jar!/B.kt`) goes back to the server as
 * it gave it. `file:` URIs stay as Monaco writes them, which servers read.
 */
export function serverUri(uri: Uri): string {
  return uri.scheme === 'file' ? uri.toString() : uri.toString(true);
}

/** Definition-like results as links (a plain location links its range to itself). */
export function asLinks(
  r: L.Location | L.Location[] | L.LocationLink[] | null | undefined,
): L.LocationLink[] {
  if (!r) return [];
  return (Array.isArray(r) ? r : [r]).map((l) =>
    'targetUri' in l
      ? l
      : { targetUri: l.uri, targetRange: l.range, targetSelectionRange: l.range },
  );
}

/** The server's completion item behind each of Monaco's (for `completionItem/resolve`). */
const completionOriginals = new WeakMap<languages.CompletionItem, L.CompletionItem>();

const CLIENT_CAPABILITIES = {
  general: { positionEncodings: ['utf-16'] },
  workspace: {
    // Library sources the server serves (`jar:`, `jrt:`), for go to definition into them.
    textDocumentContent: { dynamicRegistration: false },
    applyEdit: true,
    workspaceEdit: { documentChanges: true },
    configuration: true,
    workspaceFolders: true,
  },
  window: { workDoneProgress: true, showDocument: { support: true } },
  textDocument: {
    synchronization: { didSave: true, dynamicRegistration: false },
    completion: {
      completionItem: {
        snippetSupport: true,
        documentationFormat: ['markdown', 'plaintext'],
        deprecatedSupport: true,
        preselectSupport: true,
        tagSupport: { valueSet: [1] },
        insertReplaceSupport: true,
        labelDetailsSupport: true,
        resolveSupport: { properties: ['documentation', 'detail', 'additionalTextEdits'] },
      },
      contextSupport: true,
    },
    hover: { contentFormat: ['markdown', 'plaintext'] },
    signatureHelp: {
      signatureInformation: {
        documentationFormat: ['markdown', 'plaintext'],
        parameterInformation: { labelOffsetSupport: true },
      },
      contextSupport: true,
    },
    definition: { linkSupport: true },
    declaration: { linkSupport: true },
    typeDefinition: { linkSupport: true },
    implementation: { linkSupport: true },
    references: {},
    documentHighlight: {},
    documentSymbol: { hierarchicalDocumentSymbolSupport: true },
    rename: { prepareSupport: true },
    formatting: {},
    rangeFormatting: {},
    codeAction: {
      codeActionLiteralSupport: {
        codeActionKind: {
          valueSet: [
            '',
            'quickfix',
            'refactor',
            'refactor.extract',
            'refactor.inline',
            'refactor.rewrite',
            'source',
            'source.organizeImports',
          ],
        },
      },
      isPreferredSupport: true,
      disabledSupport: true,
    },
    inlayHint: {},
    publishDiagnostics: { relatedInformation: false, tagSupport: { valueSet: [1, 2] } },
  },
};

const COMPLETION_KINDS: Record<number, languages.CompletionItemKind> = {};
const SYMBOL_KINDS: Record<number, languages.SymbolKind> = {};

/** Fills the LSP → Monaco completion kind table (once Monaco is loaded). */
export function initKinds(monaco: MonacoApi): void {
  const K = monaco.languages.CompletionItemKind;
  const order = [
    K.Text,
    K.Method,
    K.Function,
    K.Constructor,
    K.Field,
    K.Variable,
    K.Class,
    K.Interface,
    K.Module,
    K.Property,
    K.Unit,
    K.Value,
    K.Enum,
    K.Keyword,
    K.Snippet,
    K.Color,
    K.File,
    K.Reference,
    K.Folder,
    K.EnumMember,
    K.Constant,
    K.Struct,
    K.Event,
    K.Operator,
    K.TypeParameter,
  ];
  order.forEach((k, i) => (COMPLETION_KINDS[i + 1] = k));
  const S = monaco.languages.SymbolKind;
  const symbols = [
    S.File,
    S.Module,
    S.Namespace,
    S.Package,
    S.Class,
    S.Method,
    S.Property,
    S.Field,
    S.Constructor,
    S.Enum,
    S.Interface,
    S.Function,
    S.Variable,
    S.Constant,
    S.String,
    S.Number,
    S.Boolean,
    S.Array,
    S.Object,
    S.Key,
    S.Null,
    S.EnumMember,
    S.Struct,
    S.Event,
    S.Operator,
    S.TypeParameter,
  ];
  symbols.forEach((k, i) => (SYMBOL_KINDS[i + 1] = k));
}

/** Whether two ranges touch. */
function overlaps(a: L.Range, b: L.Range): boolean {
  const before = (x: L.Position, y: L.Position) =>
    x.line < y.line || (x.line === y.line && x.character < y.character);
  return !before(a.end, b.start) && !before(b.end, a.start);
}

// --- Conversions --------------------------------------------------------------------------------

export function toPosition(p: { lineNumber: number; column: number }): L.Position {
  return { line: p.lineNumber - 1, character: p.column - 1 };
}

export function toRange(r: {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}): L.Range {
  return {
    start: { line: r.startLineNumber - 1, character: r.startColumn - 1 },
    end: { line: r.endLineNumber - 1, character: r.endColumn - 1 },
  };
}

export function toMonacoRange(m: MonacoApi, r: L.Range) {
  return new m.Range(r.start.line + 1, r.start.character + 1, r.end.line + 1, r.end.character + 1);
}

function toEdit(e: L.TextEdit): languages.TextEdit {
  return {
    range: {
      startLineNumber: e.range.start.line + 1,
      startColumn: e.range.start.character + 1,
      endLineNumber: e.range.end.line + 1,
      endColumn: e.range.end.character + 1,
    },
    text: e.newText,
  };
}

/** LSP hover/documentation content as Monaco markdown (never trusted: no command links). */
export function toMarkdown(c: L.MarkupContent | L.MarkedString | string): { value: string } {
  if (typeof c === 'string') return { value: c };
  if ('kind' in c) {
    return { value: c.kind === 'markdown' ? c.value : `\`\`\`\n${c.value}\n\`\`\`` };
  }
  return { value: `\`\`\`${c.language}\n${c.value}\n\`\`\`` };
}

/** Definition-like results for Monaco, with the span of the name they start from. */
function toLocationLinks(
  m: MonacoApi,
  r: L.Location | L.Location[] | L.LocationLink[] | null,
): languages.LocationLink[] {
  return asLinks(r).map((l) => ({
    uri: m.Uri.parse(l.targetUri),
    range: toMonacoRange(m, l.targetRange),
    targetSelectionRange: toMonacoRange(m, l.targetSelectionRange),
    ...(l.originSelectionRange
      ? { originSelectionRange: toMonacoRange(m, l.originSelectionRange) }
      : {}),
  }));
}

function toLocations(
  m: MonacoApi,
  r: L.Location | L.Location[] | L.LocationLink[] | null,
): languages.Location[] {
  if (!r) return [];
  const list = Array.isArray(r) ? r : [r];
  return list.map((l) =>
    'targetUri' in l
      ? { uri: m.Uri.parse(l.targetUri), range: toMonacoRange(m, l.targetSelectionRange) }
      : { uri: m.Uri.parse(l.uri), range: toMonacoRange(m, l.range) },
  );
}

function toSymbol(
  m: MonacoApi,
  s: L.DocumentSymbol | L.SymbolInformation,
): languages.DocumentSymbol {
  const kind = SYMBOL_KINDS[s.kind] ?? m.languages.SymbolKind.Variable;
  if ('location' in s) {
    const range = toMonacoRange(m, s.location.range);
    return {
      name: s.name,
      detail: s.containerName ?? '',
      kind,
      tags: [],
      range,
      selectionRange: range,
    };
  }
  return {
    name: s.name,
    detail: s.detail ?? '',
    kind,
    tags: s.deprecated ? [m.languages.SymbolTag.Deprecated] : [],
    range: toMonacoRange(m, s.range),
    selectionRange: toMonacoRange(m, s.selectionRange),
    children: (s.children ?? []).map((c) => toSymbol(m, c)),
  };
}

/** An LSP workspace edit as Monaco's (rename, code actions). */
export function toWorkspaceEdit(m: MonacoApi, w: L.WorkspaceEdit): languages.WorkspaceEdit {
  const edits: languages.IWorkspaceTextEdit[] = [];
  const add = (uri: string, list: L.TextEdit[]) => {
    const resource: Uri = m.Uri.parse(uri);
    for (const e of list) edits.push({ resource, textEdit: toEdit(e), versionId: undefined });
  };
  for (const [uri, list] of Object.entries(w.changes ?? {})) add(uri, list);
  for (const c of w.documentChanges ?? []) {
    if ('textDocument' in c) add(c.textDocument.uri, c.edits);
  }
  return { edits };
}
