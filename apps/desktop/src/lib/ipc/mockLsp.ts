// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Language servers for the browser mock: a few known servers (with the user's entries from
 * `editor-lsp`), Termwire's managed installs (progress, cancel, removal, the Node.js runtime) and
 * a tiny server that answers `initialize`, so the editor shows a running server once one is
 * installed, and that knows the words of its project's files: it finds a word's usages (its
 * first `fn`/`let`/`const`/… is its declaration) and renames it everywhere. Nothing is found on
 * the PATH, except an older program a test puts there (`window.__mockLspOnPath`): it runs in
 * place of the known server until that is installed, as Kotlin's fwcd server does.
 */
import type { LspInstallProgress, LspManagedStatus, LspServerInfo, LspServerPref } from './index';
import { mockTextFiles } from './mockFs';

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
  [
    'kotlin',
    'Kotlin',
    ['kotlin'],
    'kotlin-lsp',
    ['--stdio'],
    '271.3588.0',
    375_052_873,
    1_217_000_000,
  ],
];

/** Older programs on the mock PATH, by server id: their command (`__mockLspOnPath`). */
const onPath = new Map<string, string>();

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
      const older = have ? undefined : onPath.get(id);
      return {
        id,
        name,
        languages: [...languages],
        command: older ?? command,
        args: older ? [] : [...args],
        enabled: true,
        path: have
          ? node
            ? `${FOLDER}/node/${NODE.version}/bin/node`
            : `${FOLDER}/${id}/${have}/${command}`
          : older
            ? `/usr/local/bin/${older}`
            : null,
        source: have ? 'managed' : older ? 'path' : null,
        fallback: !!older,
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
        fallback: false,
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

interface Pos {
  line: number;
  character: number;
}
interface Range {
  start: Pos;
  end: Pos;
}

/** A running mock server: where it sends, its project, and the documents opened in it. */
interface MockSession {
  ch: MockChannel<unknown>;
  root: string;
  docs: Map<string, string>;
}

/** The program of every server started, in order (`__mockLspStarted`). */
const started: string[] = [];

/** Mock server sessions, by id. */
const sessions = new Map<string, MockSession>();
let nextSession = 1;

const WORD = /[A-Za-z_][A-Za-z0-9_]*/g;
const KEYWORDS = new Set(['fn', 'let', 'mut', 'const', 'struct', 'enum', 'pub', 'use', 'mod']);
const DECLARES = /\b(?:fn|let|let mut|const|static|struct|enum|type|mod)\s+$/;

const pathOf = (uri: string) => decodeURIComponent(uri.replace(/^file:\/\//, ''));
const uriOf = (path: string) => `file://${path.split('/').map(encodeURIComponent).join('/')}`;
const extOf = (path: string) => /\.[^./]+$/.exec(path)?.[0] ?? '';

/** The text of every file of the session's project like `uri` (open ones as they are open). */
function project(s: MockSession, uri: string): Map<string, string> {
  const texts = new Map<string, string>();
  for (const f of mockTextFiles(s.root, extOf(pathOf(uri)))) texts.set(uriOf(f.path), f.text);
  for (const [u, t] of s.docs) texts.set(u, t);
  return texts;
}

/** The word at `pos` of `text`, and its range. */
function wordAt(text: string, pos: Pos): { word: string; range: Range } | null {
  const line = text.split('\n')[pos.line] ?? '';
  for (const m of line.matchAll(WORD)) {
    const end = m.index + m[0].length;
    if (m.index <= pos.character && pos.character <= end)
      return {
        word: m[0],
        range: {
          start: { line: pos.line, character: m.index },
          end: { line: pos.line, character: end },
        },
      };
  }
  return null;
}

/** Every place `word` is in `texts`, and whether it is declared there. */
function places(texts: Map<string, string>, word: string) {
  const found: { uri: string; range: Range; declares: boolean }[] = [];
  for (const [uri, text] of texts)
    text.split('\n').forEach((line, i) => {
      for (const m of line.matchAll(WORD))
        if (m[0] === word)
          found.push({
            uri,
            range: {
              start: { line: i, character: m.index },
              end: { line: i, character: m.index + word.length },
            },
            declares: DECLARES.test(line.slice(0, m.index)),
          });
    });
  return found;
}

interface Request {
  id?: number | string;
  method?: string;
  params?: {
    rootUri?: string | null;
    textDocument?: { uri: string; text?: string };
    contentChanges?: { text: string }[];
    position?: Pos;
    newName?: string;
    context?: { includeDeclaration?: boolean };
  };
}

/** What the mock server answers `msg` with (`undefined`: nothing, a notification). */
function respond(s: MockSession, msg: Request): unknown {
  const p = msg.params ?? {};
  const doc = p.textDocument;
  switch (msg.method) {
    case 'initialize':
      if (p.rootUri) s.root = pathOf(p.rootUri);
      return {
        capabilities: {
          textDocumentSync: 1,
          referencesProvider: true,
          definitionProvider: true,
          renameProvider: { prepareProvider: true },
        },
        serverInfo: { name: 'mock', version: '1' },
      };
    case 'textDocument/didOpen':
      if (doc) s.docs.set(doc.uri, doc.text ?? '');
      return undefined;
    case 'textDocument/didChange': {
      const text = p.contentChanges?.at(-1)?.text;
      if (doc && text !== undefined) s.docs.set(doc.uri, text);
      return undefined;
    }
    case 'textDocument/didClose':
      if (doc) s.docs.delete(doc.uri);
      return undefined;
  }
  if (!doc || !p.position) return null;
  const texts = project(s, doc.uri);
  const at = wordAt(texts.get(doc.uri) ?? '', p.position);
  if (!at) return null;
  const all = places(texts, at.word);
  switch (msg.method) {
    case 'textDocument/references':
      return all
        .filter((x) => p.context?.includeDeclaration !== false || !x.declares)
        .map(({ uri, range }) => ({ uri, range }));
    case 'textDocument/definition':
      return all.filter((x) => x.declares).map(({ uri, range }) => ({ uri, range }));
    case 'textDocument/prepareRename':
      return KEYWORDS.has(at.word) ? null : { range: at.range, placeholder: at.word };
    case 'textDocument/rename': {
      const changes: Record<string, { range: Range; newText: string }[]> = {};
      for (const x of all)
        (changes[x.uri] ??= []).push({ range: x.range, newText: p.newName ?? '' });
      return { changes };
    }
    default:
      return null;
  }
}

function answer(session: string, message: string): void {
  const s = sessions.get(session);
  if (!s) throw { code: 'notFound', message: 'the language server is not running' };
  const msg = JSON.parse(message) as Request;
  if (msg.method === undefined) return;
  const result = respond(s, msg);
  if (msg.id === undefined) return;
  setTimeout(
    () =>
      s.ch.onmessage({
        type: 'message',
        data: JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: result ?? null }),
      }),
    20,
  );
}

export function lspHandlers(prefs: () => { servers?: LspServerPref[] }): Record<string, Handler> {
  if (typeof window !== 'undefined')
    Object.assign(window, {
      __mockLspFailNext: (id: string) => void failNext.add(id),
      __mockLspHoldNext: (id: string) => void holdNext.add(id),
      __mockLspOnPath: (id: string, command: string) => void onPath.set(id, command),
      // The programs the running servers were started with, in order.
      __mockLspStarted: () => started.slice(),
      // Every running server reports work in progress, as rust-analyzer does while it builds.
      __mockLspProgress: (title: string, message: string) => {
        for (const { ch } of sessions.values()) {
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
      started.push(server.path);
      const id = `mock-lsp-${nextSession++}`;
      sessions.set(id, { ch: a.channel as MockChannel<unknown>, root: '/', docs: new Map() });
      return id;
    },
    lsp_send: (a) => {
      answer(a.session as string, a.message as string);
      return null;
    },
    lsp_stop: (a) => {
      const ch = sessions.get(a.session as string)?.ch;
      sessions.delete(a.session as string);
      ch?.onmessage({ type: 'exit', code: 0 });
      return null;
    },
  };
}
