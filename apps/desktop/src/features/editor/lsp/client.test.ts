// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The language client against a scripted server: when it counts as busy (and when it is ready
 * again), references streamed as partial results, library documents, files changed on disk.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { editor } from 'monaco-editor';

import type { LspEvent, LspServerInfo } from '@/lib/ipc';

import type { MonacoApi } from '../monaco/loader';

const sent: Record<string, unknown>[] = [];
let channel: { onmessage: (ev: LspEvent) => void } | null = null;

vi.mock('@tauri-apps/api/core', () => ({
  Channel: class {
    onmessage: (ev: LspEvent) => void = () => undefined;
    constructor() {
      // eslint-disable-next-line @typescript-eslint/no-this-alias -- the test drives this channel
      channel = this;
    }
  },
}));

vi.mock('@/lib/ipc', () => ({
  commands: {
    lspStart: () => Promise.resolve('session-1'),
    lspSend: (_s: string, json: string) => {
      sent.push(JSON.parse(json) as Record<string, unknown>);
      return Promise.resolve(null);
    },
    lspStop: () => Promise.resolve(null),
  },
  errorMessage: (e: unknown) => String(e),
}));

const { LanguageClient, asLinks, serverUri } = await import('./client');
const { decompiledLanguage, libraryFileName, isClassFile } = await import('./library');

const deliver = (msg: Record<string, unknown>) =>
  channel?.onmessage({ type: 'message', data: JSON.stringify({ jsonrpc: '2.0', ...msg }) });

/** Answers the request for `method` sent last. */
async function answer(method: string, result: unknown): Promise<Record<string, unknown>> {
  await vi.waitFor(() => expect(sent.some((m) => m.method === method && 'id' in m)).toBe(true));
  const req = [...sent].reverse().find((m) => m.method === method && 'id' in m);
  if (!req) throw new Error(`no ${method}`);
  deliver({ id: req.id, result });
  return req;
}

const disposable = { dispose: () => undefined };

/** A Monaco stand-in with what the client touches outside its providers. */
const fakeMonaco = {
  Uri: {
    file: (p: string) => ({ scheme: 'file', toString: () => `file://${p}` }),
    parse: (u: string) => ({ scheme: u.split(':')[0], toString: () => u }),
  },
  editor: { setModelMarkers: () => undefined, registerCommand: () => disposable },
  languages: new Proxy({}, { get: () => () => disposable }),
} as unknown as MonacoApi;

const server: LspServerInfo = {
  id: 'kotlin',
  name: 'Kotlin',
  languages: ['kotlin'],
} as unknown as LspServerInfo;

function fakeModel(uri: string) {
  return {
    uri: { scheme: uri.split(':')[0], toString: (skip?: boolean) => (skip ? uri : uri) },
    getLanguageId: () => 'kotlin',
    getVersionId: () => 1,
    getValue: () => 'class A',
    onDidChangeContent: () => disposable,
    isDisposed: () => false,
  } as unknown as editor.ITextModel;
}

async function startClient(capabilities: Record<string, unknown> = {}) {
  const client = new LanguageClient(server, '/p', fakeMonaco, {
    onStatus: () => undefined,
    onProgress: () => undefined,
    onMessage: () => undefined,
    openFile: () => undefined,
    applyEdit: () => Promise.resolve(true),
    ensureModels: () => Promise.resolve(),
    contentChanged: () => undefined,
  });
  const started = client.start();
  await answer('initialize', { capabilities: { referencesProvider: true, ...capabilities } });
  await started;
  return client;
}

const progress = (token: string, value: Record<string, unknown>) =>
  deliver({ method: '$/progress', params: { token, value } });

beforeEach(() => {
  sent.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

describe('readiness', () => {
  it('is busy while the server reports work, and ready a moment after the last ends', async () => {
    const client = await startClient();
    expect(client.busy).toBe(false);
    await expect(client.whenIdle()).resolves.toBe(true);

    progress('a', { kind: 'begin', title: 'Indexing' });
    expect(client.busy).toBe(true);
    expect(client.busyWith).toBe('Indexing');
    let idle: boolean | null = null;
    void client.whenIdle().then((v) => (idle = v));

    // A round ends and the next begins at once: still busy.
    progress('a', { kind: 'end' });
    progress('b', { kind: 'begin', title: 'Indexing' });
    await new Promise((r) => setTimeout(r, 500));
    expect(idle).toBeNull();

    progress('b', { kind: 'end' });
    expect(client.busy).toBe(false);
    await vi.waitFor(() => expect(idle).toBe(true));
  });

  it('is busy while an IntelliJ server imports the project', async () => {
    const client = await startClient();
    deliver({ method: 'intellij/workspaceImportState', params: { phase: 'IMPORTING' } });
    expect(client.busy).toBe(true);
    deliver({
      method: 'intellij/workspaceImportState',
      params: { phase: 'FINISHED', folders: [] },
    });
    expect(client.busy).toBe(false);
  });

  it('stops waiting when asked to', async () => {
    const client = await startClient();
    progress('a', { kind: 'begin', title: 'Importing' });
    const abort = new AbortController();
    const waiting = client.whenIdle(abort.signal);
    abort.abort();
    await expect(waiting).resolves.toBe(false);
  });
});

describe('references', () => {
  it('streams partial results without taking them for progress', async () => {
    const client = await startClient();
    const model = fakeModel('file:///p/A.kt');
    const got: unknown[][] = [];
    const done = client.references(model, { lineNumber: 1, column: 7 }, true, (p) => got.push(p));
    const req = await answer('textDocument/references', null).catch(() => null);
    expect(req).not.toBeNull();
    const params = (req as { params: { partialResultToken?: string } }).params;
    expect(typeof params.partialResultToken).toBe('string');
    await done;

    // A second search: the server streams, then answers with the rest.
    const second = client.references(model, { lineNumber: 1, column: 7 }, true, (p) => got.push(p));
    await vi.waitFor(() =>
      expect(sent.filter((m) => m.method === 'textDocument/references')).toHaveLength(2),
    );
    const r2 = sent.filter((m) => m.method === 'textDocument/references')[1] as {
      id: number;
      params: { partialResultToken: string };
    };
    const loc = (line: number) => ({
      uri: 'file:///p/B.kt',
      range: { start: { line, character: 0 }, end: { line, character: 1 } },
    });
    progress(r2.params.partialResultToken, [loc(1), loc(2)] as never);
    progress(r2.params.partialResultToken, [loc(3)] as never);
    expect(client.busy).toBe(false);
    deliver({ id: r2.id, result: [loc(4)] });
    await expect(second).resolves.toEqual([loc(4)]);
    expect(got).toEqual([[loc(1), loc(2)], [loc(3)]]);
  });
});

describe('library documents', () => {
  it('asks the server for documents of the schemes it serves only', async () => {
    const client = await startClient({ workspace: { textDocumentContent: { schemes: ['jar'] } } });
    expect(client.contentSchemes).toEqual(['jar']);
    await expect(client.documentContent('zip:///a.zip!/b')).resolves.toBeNull();
    const text = client.documentContent('jar:///lib.jar!/a/B.kt');
    const req = await answer('workspace/textDocumentContent', { text: 'class B' });
    expect(req.params).toEqual({ uri: 'jar:///lib.jar!/a/B.kt' });
    await expect(text).resolves.toBe('class B');
  });

  it('names library files and tells decompiled Java from Kotlin', () => {
    expect(libraryFileName('/root/lib-sources.jar!/kotlin/text/StringsJVM.kt')).toBe(
      'StringsJVM.kt',
    );
    expect(libraryFileName('/usr/lib/jvm!/java.base/java/lang/String.class')).toBe('String.class');
    expect(isClassFile('String.class')).toBe(true);
    expect(isClassFile('StringsJVM.kt')).toBe(false);
    const java = '// stub\npackage java.lang;\nimport java.io.Serializable;\nint length();\n';
    expect(decompiledLanguage(java, 'kotlin')).toBe('java');
    const kotlin = '// stub\npackage kotlin.text\npublic fun String.uppercase(): String\n';
    expect(decompiledLanguage(kotlin, 'kotlin')).toBe('kotlin');
  });
});

describe('files changed on disk', () => {
  it('tells the server which files changed', async () => {
    const client = await startClient();
    client.filesChanged(['file:///p/A.kt', 'file:///p/B.kt']);
    await vi.waitFor(() =>
      expect(sent.find((m) => m.method === 'workspace/didChangeWatchedFiles')).toEqual({
        jsonrpc: '2.0',
        method: 'workspace/didChangeWatchedFiles',
        params: {
          changes: [
            { uri: 'file:///p/A.kt', type: 2 },
            { uri: 'file:///p/B.kt', type: 2 },
          ],
        },
      }),
    );
  });
});

describe('conversions', () => {
  it('turns locations into links and keeps where a link starts', () => {
    const r = { start: { line: 1, character: 2 }, end: { line: 1, character: 5 } };
    expect(asLinks({ uri: 'file:///a', range: r })).toEqual([
      { targetUri: 'file:///a', targetRange: r, targetSelectionRange: r },
    ]);
    const link = {
      originSelectionRange: r,
      targetUri: 'x',
      targetRange: r,
      targetSelectionRange: r,
    };
    expect(asLinks([link])).toEqual([link]);
    expect(asLinks(null)).toEqual([]);
  });

  it('gives library URIs back to servers unescaped', () => {
    const uri = (s: string, encoded: string, raw: string) =>
      ({ scheme: s, toString: (skip?: boolean) => (skip ? raw : encoded) }) as never;
    expect(serverUri(uri('jar', 'jar:///a.jar%21/B.kt', 'jar:///a.jar!/B.kt'))).toBe(
      'jar:///a.jar!/B.kt',
    );
    expect(serverUri(uri('file', 'file:///a%20b.kt', 'file:///a b.kt'))).toBe('file:///a%20b.kt');
  });
});
