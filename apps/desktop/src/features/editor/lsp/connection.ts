// SPDX-License-Identifier: GPL-3.0-or-later
/** JSON-RPC 2.0 over a language server session of the core (`lsp_start` / `lsp_send`). */
import { Channel } from '@tauri-apps/api/core';

import { commands, type LspEvent, errorMessage } from '@/lib/ipc';

type Handler = (params: unknown) => unknown;

interface Message {
  jsonrpc: '2.0';
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export class RpcError extends Error {
  constructor(
    public readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

/** A request the server did not answer in time (it is cancelled). */
const TIMEOUT_MS = 30_000;

/**
 * How long searches over the whole project may take (Find Usages, Rename): in a large project
 * they take minutes, and the user can cancel them.
 */
export const LONG_TIMEOUT_MS = 30 * 60_000;

export class Connection {
  private session: string | null = null;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    {
      resolve: (v: unknown) => void;
      reject: (e: unknown) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private readonly requestHandlers = new Map<string, Handler>();
  private readonly notificationHandlers = new Map<string, Handler>();
  /** The server's diagnostic output (for "Show log"). */
  readonly log: string[] = [];
  onExit: (code: number | null) => void = () => undefined;

  /** Starts server `serverId` in `root`. */
  async start(serverId: string, root: string): Promise<void> {
    const channel = new Channel<LspEvent>();
    channel.onmessage = (ev) => this.receive(ev);
    this.session = await commands.lspStart(serverId, root, channel);
  }

  private receive(ev: LspEvent): void {
    if (ev.type === 'log') {
      this.log.push(ev.line);
      if (this.log.length > 2000) this.log.splice(0, this.log.length - 2000);
      return;
    }
    if (ev.type === 'exit') {
      this.session = null;
      // What it said last tells why it stopped ("Unknown binary…", a missing runtime).
      const said = this.log
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(-3)
        .join(' · ');
      const message = said ? `the language server stopped: ${said}` : 'the language server stopped';
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new RpcError(-32099, message));
      }
      this.pending.clear();
      this.onExit(ev.code ?? null);
      return;
    }
    let msg: Message;
    try {
      msg = JSON.parse(ev.data) as Message;
    } catch {
      return;
    }
    if (msg.method !== undefined && msg.id !== undefined && msg.id !== null) {
      void this.answer(msg.id, msg.method, msg.params);
    } else if (msg.method !== undefined) {
      this.notificationHandlers.get(msg.method)?.(msg.params);
    } else if (typeof msg.id === 'number') {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new RpcError(msg.error.code, msg.error.message));
      else p.resolve(msg.result ?? null);
    }
  }

  private async answer(id: number | string, method: string, params: unknown): Promise<void> {
    const handler = this.requestHandlers.get(method);
    if (!handler) {
      this.send({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `${method} is not supported` },
      });
      return;
    }
    try {
      this.send({ jsonrpc: '2.0', id, result: (await handler(params)) ?? null });
    } catch (e) {
      this.send({
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: errorMessage(e) },
      });
    }
  }

  private send(msg: Message): void {
    if (!this.session) return;
    void commands.lspSend(this.session, JSON.stringify(msg)).catch(() => undefined);
  }

  get running(): boolean {
    return this.session !== null;
  }

  request<T>(
    method: string,
    params: unknown,
    token?: { onCancellationRequested: (l: () => void) => unknown },
    timeoutMs = TIMEOUT_MS,
  ): Promise<T> {
    if (!this.session)
      return Promise.reject(new RpcError(-32099, 'the language server is not running'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.notify('$/cancelRequest', { id });
        reject(new RpcError(-32800, `${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      token?.onCancellationRequested(() => {
        if (!this.pending.has(id)) return;
        clearTimeout(timer);
        this.pending.delete(id);
        this.notify('$/cancelRequest', { id });
        reject(new RpcError(-32800, 'cancelled'));
      });
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.send({ jsonrpc: '2.0', method, params });
  }

  onRequest(method: string, handler: Handler): void {
    this.requestHandlers.set(method, handler);
  }

  onNotification(method: string, handler: Handler): void {
    this.notificationHandlers.set(method, handler);
  }

  stop(): void {
    const s = this.session;
    this.session = null;
    if (s) void commands.lspStop(s);
  }
}
