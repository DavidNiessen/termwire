// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LspInstallProgress, LspServerInfo } from '@/lib/ipc';

let channel: { onmessage: (p: LspInstallProgress) => void } | null = null;
let finish: ((v: unknown) => void) | null = null;
let fail: ((e: unknown) => void) | null = null;
const lspInstall = vi.fn(
  (_id: string, ch: { onmessage: (p: LspInstallProgress) => void }) =>
    new Promise((resolve, reject) => {
      channel = ch;
      finish = resolve;
      fail = reject;
    }),
);
const toastError = vi.fn<(...a: unknown[]) => void>();
const refreshServers = vi.fn(() => Promise.resolve());

vi.mock('@tauri-apps/api/core', () => ({
  Channel: class {
    onmessage: (p: LspInstallProgress) => void = () => undefined;
  },
}));
vi.mock('@/lib/ipc', () => ({
  commands: { lspInstall: (...a: [string, never]) => lspInstall(...a) },
  errorMessage: (e: unknown) => (e as { message: string }).message,
}));
vi.mock('@/lib/queries', () => ({ queryClient: { invalidateQueries: () => Promise.resolve() } }));
vi.mock('@/lib/i18n', () => ({
  default: { t: (k: string, o?: Record<string, string>) => `${k}:${o?.name ?? ''}` },
}));
vi.mock('sonner', () => ({ toast: { error: (...a: unknown[]) => toastError(...a) } }));
vi.mock('../store', () => ({
  without: (o: Record<string, unknown>, k: string) =>
    Object.fromEntries(Object.entries(o).filter(([key]) => key !== k)),
}));
const startWhenInstalled = vi.fn<(...a: unknown[]) => void>();
vi.mock('./manager', () => ({
  refreshServers: () => refreshServers(),
  startWhenInstalled: (...a: unknown[]) => startWhenInstalled(...a),
}));

const {
  formatBytes,
  installServer,
  languageName,
  offersReplacement,
  percent,
  serverStatus,
  useLspInstalls,
} = await import('./installs');

function server(patch: Partial<LspServerInfo> = {}): LspServerInfo {
  return {
    id: 'typescript',
    name: 'TypeScript',
    languages: ['typescript'],
    command: 'typescript-language-server',
    args: ['--stdio'],
    enabled: true,
    path: null,
    source: null,
    builtin: true,
    managed: {
      version: '6.1.0',
      installed: null,
      available: true,
      needsNode: true,
      downloadSize: 0,
      disk: 0,
      installing: false,
      license: 'Apache-2.0',
    },
    needs: null,
    fallback: false,
    ...patch,
  };
}

describe('server status', () => {
  it('tells where a server comes from, the user’s command first', () => {
    expect(serverStatus(server())).toBe('available');
    const managed = server().managed;
    if (!managed) throw new Error('managed');
    expect(serverStatus(server({ managed: { ...managed, available: false } }))).toBe('unsupported');
    expect(
      serverStatus(
        server({ source: 'managed', path: '/x', managed: { ...managed, installed: '6.1.0' } }),
      ),
    ).toBe('managed');
    expect(serverStatus(server({ managed: { ...managed, installed: '6.0.0' } }))).toBe('update');
    expect(serverStatus(server({ source: 'path', path: '/usr/bin/x' }))).toBe('path');
    expect(
      serverStatus(
        server({ source: 'custom', path: '/x', managed: { ...managed, installed: '6.1.0' } }),
      ),
    ).toBe('custom');
    expect(serverStatus(server({ id: 'gopls', managed: null, needs: 'Go' }))).toBe('needs');
    expect(serverStatus(server({ id: 'mine', managed: null, builtin: false }))).toBe('missing');
  });

  it('offers the current server in place of an outdated one it can install', () => {
    const managed = server().managed;
    if (!managed) throw new Error('managed');
    const fwcd = server({
      id: 'kotlin',
      command: 'kotlin-language-server',
      args: [],
      source: 'path',
      path: '/usr/local/bin/kotlin-language-server',
      fallback: true,
      managed: { ...managed, needsNode: false, downloadSize: 375_052_873 },
    });
    expect(serverStatus(fwcd)).toBe('fallback');
    expect(offersReplacement(fwcd)).toBe(true);
    // Not when Termwire cannot install it here, or it is installed (then it runs), or the user
    // chose the program.
    expect(offersReplacement({ ...fwcd, managed: { ...managed, available: false } })).toBe(false);
    expect(
      offersReplacement({ ...fwcd, source: 'managed', managed: { ...managed, installed: '1' } }),
    ).toBe(false);
    expect(offersReplacement({ ...fwcd, source: 'custom' })).toBe(false);
    expect(offersReplacement({ ...fwcd, managed: null })).toBe(false);
    // The known server on the PATH is no fallback.
    expect(offersReplacement({ ...fwcd, fallback: false })).toBe(false);
    expect(offersReplacement(undefined)).toBe(false);
  });

  it('names languages and sizes', () => {
    expect(languageName('typescript')).toBe('TypeScript');
    expect(languageName('cpp')).toBe('C++');
    expect(languageName('elixir')).toBe('Elixir');
    expect(percent({ step: 'download', fraction: 0.424 })).toBe(42);
    expect(percent(undefined)).toBe(0);
    expect(formatBytes(15_754_079)).toBe('15 MB');
    expect(formatBytes(null)).toBe('0 B');
  });
});

describe('installing', () => {
  beforeEach(() => {
    toastError.mockReset();
    refreshServers.mockClear();
    startWhenInstalled.mockClear();
    useLspInstalls.setState({}, true);
  });

  it('shows progress, then refreshes the servers', async () => {
    const done = installServer(server(), { label: 'TypeScript', uri: 'file:///a.ts' });
    expect(useLspInstalls.getState().typescript).toEqual({ step: 'runtime', fraction: 0 });
    // A second click while it runs does nothing.
    expect(await installServer(server())).toBe(false);
    channel?.onmessage({ step: 'packages', fraction: 0.42 });
    expect(useLspInstalls.getState().typescript).toEqual({ step: 'packages', fraction: 0.42 });
    finish?.('6.1.0');
    expect(await done).toBe(true);
    expect(useLspInstalls.getState().typescript).toBeUndefined();
    expect(refreshServers).toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    // The server starts for the document that asked.
    expect(startWhenInstalled.mock.calls).toEqual([['file:///a.ts']]);
  });

  it('says why it failed, with Retry; a cancel says nothing', async () => {
    let done = installServer(server(), { label: 'TypeScript', uri: 'file:///a.ts' });
    fail?.({ code: 'internal', message: 'download failed: SHA-256 mismatch' });
    expect(await done).toBe(false);
    expect(toastError).toHaveBeenCalledTimes(1);
    const [title, opts] = toastError.mock.calls[0] as [
      string,
      { description: string; action: { label: string } },
    ];
    expect(title).toBe('lsp.installFailed:TypeScript');
    expect(opts.description).toContain('SHA-256');
    expect(opts.action.label).toContain('lsp.retry');
    expect(useLspInstalls.getState().typescript).toBeUndefined();
    expect(startWhenInstalled).toHaveBeenLastCalledWith('file:///a.ts', false);

    done = installServer(server(), { label: 'TypeScript', uri: 'file:///a.ts' });
    fail?.({ code: 'cancelled', message: 'cancelled' });
    expect(await done).toBe(false);
    expect(toastError).toHaveBeenCalledTimes(1);
  });
});
