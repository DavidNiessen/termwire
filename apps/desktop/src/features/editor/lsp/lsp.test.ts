// SPDX-License-Identifier: GPL-3.0-or-later
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LspEvent } from '@/lib/ipc';

const sent: string[] = [];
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
      sent.push(json);
      return Promise.resolve(null);
    },
    lspStop: () => Promise.resolve(null),
  },
}));

const { Connection, RpcError } = await import('./connection');
const { toMarkdown, toPosition, toRange } = await import('./client');
const { splitCommand } = await import('./LspSettings');

const last = () => JSON.parse(sent.at(-1) ?? 'null') as Record<string, unknown>;
const deliver = (msg: unknown) =>
  channel?.onmessage({ type: 'message', data: JSON.stringify(msg) });

describe('Connection', () => {
  beforeEach(() => {
    sent.length = 0;
    channel = null;
  });
  afterEach(() => vi.useRealTimers());

  it('matches responses to requests', async () => {
    const c = new Connection();
    await c.start('rust-analyzer', '/p');
    const p = c.request<{ ok: boolean }>('initialize', { a: 1 });
    expect(last()).toMatchObject({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { a: 1 } });
    deliver({ jsonrpc: '2.0', id: 1, result: { ok: true } });
    await expect(p).resolves.toEqual({ ok: true });
  });

  it('rejects with the server error', async () => {
    const c = new Connection();
    await c.start('x', '/p');
    const p = c.request('textDocument/hover', {});
    deliver({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'nope' } });
    await expect(p).rejects.toBeInstanceOf(RpcError);
  });

  it('answers server requests and reports unknown methods', async () => {
    const c = new Connection();
    await c.start('x', '/p');
    c.onRequest('workspace/configuration', () => [{}]);
    deliver({ jsonrpc: '2.0', id: 7, method: 'workspace/configuration', params: {} });
    await vi.waitFor(() => expect(last()).toEqual({ jsonrpc: '2.0', id: 7, result: [{}] }));
    deliver({ jsonrpc: '2.0', id: 'a', method: 'window/unknown' });
    await vi.waitFor(() => expect(last()).toMatchObject({ id: 'a', error: { code: -32601 } }));
  });

  it('dispatches notifications and keeps the log', async () => {
    const c = new Connection();
    await c.start('x', '/p');
    const seen = vi.fn();
    c.onNotification('textDocument/publishDiagnostics', seen);
    deliver({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: 'u' } });
    channel?.onmessage({ type: 'log', line: 'hello' });
    expect(seen).toHaveBeenCalledWith({ uri: 'u' });
    expect(c.log).toEqual(['hello']);
  });

  it('fails pending requests when the server exits', async () => {
    const c = new Connection();
    await c.start('x', '/p');
    const exit = vi.fn();
    c.onExit = exit;
    const p = c.request('shutdown', null);
    channel?.onmessage({ type: 'exit', code: 1 });
    await expect(p).rejects.toThrow('stopped');
    expect(exit).toHaveBeenCalledWith(1);
    expect(c.running).toBe(false);
    await expect(c.request('x', null)).rejects.toThrow('not running');
  });

  it('says what the server printed before it stopped', async () => {
    const c = new Connection();
    await c.start('x', '/p');
    const p = c.request('initialize', {});
    channel?.onmessage({ type: 'log', line: "error: Unknown binary 'rust-analyzer.exe'" });
    channel?.onmessage({ type: 'exit', code: 1 });
    await expect(p).rejects.toThrow(
      "the language server stopped: error: Unknown binary 'rust-analyzer.exe'",
    );
  });

  it('cancels a request that times out', async () => {
    vi.useFakeTimers();
    const c = new Connection();
    await c.start('x', '/p');
    const p = c.request('slow', null);
    const assertion = expect(p).rejects.toThrow('timed out');
    vi.advanceTimersByTime(30_000);
    await assertion;
    expect(last()).toEqual({ jsonrpc: '2.0', method: '$/cancelRequest', params: { id: 1 } });
  });
});

describe('conversions', () => {
  it('maps Monaco positions and ranges to zero-based LSP ones', () => {
    expect(toPosition({ lineNumber: 3, column: 5 })).toEqual({ line: 2, character: 4 });
    expect(toRange({ startLineNumber: 1, startColumn: 1, endLineNumber: 2, endColumn: 4 })).toEqual(
      { start: { line: 0, character: 0 }, end: { line: 1, character: 3 } },
    );
  });

  it('renders hover contents as markdown', () => {
    expect(toMarkdown('plain')).toEqual({ value: 'plain' });
    expect(toMarkdown({ kind: 'markdown', value: '**b**' })).toEqual({ value: '**b**' });
    expect(toMarkdown({ kind: 'plaintext', value: 'x < y' })).toEqual({ value: '```\nx < y\n```' });
    expect(toMarkdown({ language: 'rust', value: 'fn f()' })).toEqual({
      value: '```rust\nfn f()\n```',
    });
  });
});

describe('splitCommand', () => {
  it('splits words and keeps quoted groups', () => {
    expect(splitCommand('typescript-language-server --stdio')).toEqual([
      'typescript-language-server',
      '--stdio',
    ]);
    expect(splitCommand('"/opt/my tools/ls" --log  "a b"')).toEqual([
      '/opt/my tools/ls',
      '--log',
      'a b',
    ]);
  });
});
