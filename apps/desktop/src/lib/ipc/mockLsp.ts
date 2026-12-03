// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Language servers for the browser mock: a few known servers (with the user's entries from
 * `editor-lsp`), Termwire's managed installs (progress, cancel, removal, the Node.js runtime) and
 * a tiny server that answers `initialize`, so the editor shows a running server once one is
 * installed. Nothing is ever found on the PATH.
 */
import type { LspInstallProgress, LspManagedStatus, LspServerInfo, LspServerPref } from './index';

type Handler = (args: Record<string, unknown>) => unknown;

interface MockChannel<T> {
  onmessage: (msg: T) => void;
}

const FOLDER = '/home/you/.local/share/termwire/lsp';
const NODE = { version: '24.23.0', size: 58_497_812, disk: 196_000_000 };

/** `[id, name, languages, command, args, managed version, download size, disk, needs]` */
const KNOWN: [
  string,
  string,
  string[],
  string,
  string[],
  string | null,
  number,
  number,
  string?,
][] = [
  [
    'rust-analyzer',
    'rust-analyzer',
    ['rust'],
    'rust-analyzer',
    [],
    '2026-11-30',
    15_754_079,
    41_000_000,
  ],
  [
    'typescript',
    'TypeScript',
    ['typescript', 'javascript'],
    'typescript-language-server',
    ['--stdio'],
    '6.1.0',
    0,
    24_000_000,
  ],
  ['pyright', 'Pyright', ['python'], 'pyright-langserver', ['--stdio'], '1.1.414', 0, 19_000_000],
  ['gopls', 'gopls', ['go'], 'gopls', [], null, 0, 0, 'Go'],
];

/** Installed managed servers (and `node`), by id: their version. */
const installed = new Map<string, string>();
/** Running installs, by id: cancelling one. */
const installing = new Map<string, () => void>();
/** The next install of these ids fails (tests: `window.__mockLspFailNext(id)`). */
const failNext = new Set<string>();
/** The next install of these ids waits at its first step until cancelled (`__mockLspHoldNext`). */
const holdNext = new Set<string>();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function knownOf(id: string) {
  return KNOWN.find((k) => k[0] === id);
}

function servers(prefs: { servers?: LspServerPref[] }): LspServerInfo[] {
  const list: LspServerInfo[] = KNOWN.map(
    ([id, name, languages, command, args, version, size, disk, needs]) => {
      const have = installed.get(id) ?? null;
      const node = id === 'typescript' || id === 'pyright';
      return {
        id,
        name,
        languages: [...languages],
        command,
        args: [...args],
        enabled: true,
        path: have
          ? node
            ? `${FOLDER}/node/${NODE.version}/bin/node`
            : `${FOLDER}/${id}/${have}/${command}`
          : null,
        source: have ? 'managed' : null,
        builtin: true,
        managed: version
          ? {
              version,
              installed: have,
              available: true,
              needsNode: node,
              downloadSize: size,
              disk: have ? disk : 0,
              installing: installing.has(id),
              license: 'MIT',
            }
          : null,
        needs: needs ?? null,
      };
    },
  );
  for (const p of prefs.servers ?? []) {
    const id = p.id ?? '';
    let s = list.find((x) => x.id === id);
    if (!s && id && p.command) {
      s = {
        id,
        name: id,
        languages: [],
        command: '',
        args: [],
        enabled: true,
        path: null,
        source: null,
        builtin: false,
        managed: null,
        needs: null,
      };
      list.push(s);
    }
    if (!s) continue;
    s.name = p.name ?? s.name;
    s.languages = p.languages ?? s.languages;
    const known = knownOf(id);
    if (p.command && p.command !== known?.[3]) {
      // The user's own command: never found on the mock PATH.
      s.path = null;
      s.source = null;
    }
    s.command = p.command ?? s.command;
    s.args = p.args ?? s.args;
    s.enabled = p.enabled ?? s.enabled;
  }
  return list;
}

function managedStatus(): LspManagedStatus {
  let disk = 0;
  for (const id of installed.keys()) disk += id === 'node' ? NODE.disk : (knownOf(id)?.[7] ?? 0);
  return {
    supported: true,
    node: {
      version: NODE.version,
      installed: installed.get('node') ?? null,
      available: true,
      downloadSize: NODE.size,
      disk: installed.has('node') ? NODE.disk : 0,
    },
    disk,
    folder: FOLDER,
  };
}

/** Plays an install: the runtime first (Node-based servers), then the server, in small steps. */
async function install(a: Record<string, unknown>): Promise<string> {
  const id = a.serverId as string;
  const channel = a.channel as MockChannel<LspInstallProgress>;
  const k = knownOf(id);
  const version = k?.[5];
  if (!k || !version) throw { code: 'notFound', message: `Termwire does not install ${id}` };
  if (installing.has(id))
    throw { code: 'conflict', message: 'this language server is already being installed' };
  const run = { cancelled: false };
  installing.set(id, () => {
    run.cancelled = true;
  });
  try {
    const node = id === 'typescript' || id === 'pyright';
    const runtime = node && !installed.has('node');
    const steps: LspInstallProgress[] = [];
    if (runtime) for (let i = 0; i <= 6; i++) steps.push({ step: 'runtime', fraction: i * 0.1 });
    const from = runtime ? 0.6 : 0;
    for (let i = 1; i <= 8; i++)
      steps.push({
        step: node ? 'packages' : i < 7 ? 'download' : 'unpack',
        fraction: from + ((1 - from) * i) / 8,
      });
    const hold = holdNext.delete(id);
    for (const p of steps) {
      await sleep(120);
      while (hold && !run.cancelled) await sleep(50);
      if (run.cancelled) throw { code: 'cancelled', message: 'cancelled' };
      if (p.step === 'packages' && runtime) installed.set('node', NODE.version);
      if (failNext.has(id) && (p.fraction ?? 0) > 0.5) {
        failNext.delete(id);
        throw { code: 'internal', message: 'download failed: connection reset' };
      }
      channel.onmessage(p);
    }
    installed.set(id, version);
    return version;
  } finally {
    installing.delete(id);
  }
}

/** Mock server sessions, by id. */
const sessions = new Map<string, MockChannel<unknown>>();
let nextSession = 1;

function answer(session: string, message: string): void {
  const ch = sessions.get(session);
  if (!ch) throw { code: 'notFound', message: 'the language server is not running' };
  const msg = JSON.parse(message) as { id?: number | string; method?: string };
  if (msg.id === undefined || msg.method === undefined) return;
  const result =
    msg.method === 'initialize'
      ? { capabilities: { textDocumentSync: 1 }, serverInfo: { name: 'mock', version: '1' } }
      : null;
  setTimeout(
    () =>
      ch.onmessage({
        type: 'message',
        data: JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }),
      }),
    20,
  );
}

export function lspHandlers(prefs: () => { servers?: LspServerPref[] }): Record<string, Handler> {
  if (typeof window !== 'undefined')
    Object.assign(window, {
      __mockLspFailNext: (id: string) => void failNext.add(id),
      __mockLspHoldNext: (id: string) => void holdNext.add(id),
      // Every running server reports work in progress, as rust-analyzer does while it builds.
      __mockLspProgress: (title: string, message: string) => {
        for (const ch of sessions.values()) {
          const send = (value: Record<string, unknown>) =>
            ch.onmessage({
              type: 'message',
              data: JSON.stringify({
                jsonrpc: '2.0',
                method: '$/progress',
                params: { token: 'mock', value },
              }),
            });
          send({ kind: 'begin', title });
          send({ kind: 'report', message });
        }
      },
    });
  return {
    lsp_servers: () => servers(prefs()),
    lsp_managed_status: () => managedStatus(),
    lsp_install: install,
    lsp_install_cancel: (a) => {
      installing.get(a.serverId as string)?.();
      return null;
    },
    lsp_uninstall: (a) => {
      installed.delete(a.serverId as string);
      return null;
    },
    lsp_uninstall_all: () => {
      installed.clear();
      return null;
    },
    lsp_start: (a) => {
      const server = servers(prefs()).find((s) => s.id === a.serverId && s.enabled);
      if (!server?.path)
        throw {
          code: 'notFound',
          message: `${server?.command ?? String(a.serverId)} is not installed`,
        };
      const id = `mock-lsp-${nextSession++}`;
      sessions.set(id, a.channel as MockChannel<unknown>);
      return id;
    },
    lsp_send: (a) => {
      answer(a.session as string, a.message as string);
      return null;
    },
    lsp_stop: (a) => {
      const ch = sessions.get(a.session as string);
      sessions.delete(a.session as string);
      ch?.onmessage({ type: 'exit', code: 0 });
      return null;
    },
  };
}
