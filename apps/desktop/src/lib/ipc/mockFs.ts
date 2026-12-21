// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * In-memory file systems for the browser mock: one for "this device", one per host and one per
 * container, with listing, mkdir, rename, move, delete, chmod and a transfer queue that copies
 * between them.
 * `window.__mockOsDrop(paths, x, y)` simulates files dropped from the OS at a viewport point;
 * `window.__mockTouch(source, path, text)` changes a file as another program would;
 * `window.__mockMakeDir(source, path, parents)` makes a folder as another program would;
 * `window.__mockGitWatched()` lists the repositories the app watches,
 * `window.__mockGitCommitOutside(message)` commits in the repository as a terminal would, and
 * `window.__mockTransferElsewhere(from, path, to, toDir)` queues a transfer as another window
 * or the `tw` CLI would (this window hears of it only through the core's event).
 */
import { emit } from '@tauri-apps/api/event';

import type {
  ContainerPlace,
  ContainerRef_Serialize as ContainerRef,
  GitConflict,
} from './bindings';
import { containerKey } from '@/features/containers/model';

import { readMockArchive } from './mockArchive';
import { LOCAL_BINARY, LOCAL_FILES, REMOTE_BINARY, REMOTE_FILES } from './mockFiles';

type Handler = (args: Record<string, unknown>) => unknown;
type Kind = 'file' | 'dir';

interface Node {
  kind: Kind;
  size: number;
  modified: number;
  mode: number;
  /** The file's bytes; generated from the path when missing. */
  content?: Uint8Array;
}

interface MemFs {
  home: string;
  nodes: Map<string, Node>;
}

interface MockTransfer {
  id: string;
  name: string;
  state: 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'paused';
  done: number;
  total: number;
  rate: number;
  error: string | null;
  sourcePath: string;
  destinationPath: string;
  /** Where the files come from and go to, named as the core names them (`placeKey`). */
  fromPlace: string;
  toPlace: string;
}

type Source =
  | { type: 'local' }
  | { type: 'remote'; hostId: string }
  | { type: 'session'; sessionId: string }
  | { type: 'container'; place: ContainerPlace; container: ContainerRef };

/** A file system of the mock: this device, a host's, a session's or a container's. */
export type MockFsSource = Source;

const fail = (code: string, message: string) => ({ code, message });

function norm(path: string): string {
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return `/${out.join('/')}`;
}

function parent(path: string): string | null {
  if (path === '/') return null;
  const i = path.lastIndexOf('/');
  return i <= 0 ? '/' : path.slice(0, i);
}

const base = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
const join = (dir: string, name: string) => (dir === '/' ? `/${name}` : `${dir}/${name}`);
const inside = (ancestor: string, path: string) =>
  path === ancestor || path.startsWith(ancestor === '/' ? '/' : `${ancestor}/`);

function build(home: string, tree: Record<string, number | null>): MemFs {
  const now = Date.now();
  const nodes = new Map<string, Node>();
  const addDir = (p: string) => {
    for (let cur: string | null = p; cur && !nodes.has(cur); cur = parent(cur))
      nodes.set(cur, { kind: 'dir', size: 0, modified: now, mode: 0o755 });
  };
  addDir(home);
  let i = 0;
  for (const [rel, size] of Object.entries(tree)) {
    const p = join(home, rel);
    i++;
    if (size === null) addDir(p);
    else {
      addDir(parent(p) ?? '/');
      nodes.set(p, { kind: 'file', size, modified: now - i * 3_600_000, mode: 0o644 });
    }
  }
  return { home, nodes };
}

const encoder = new TextEncoder();

function fromBase64(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/** Puts `files` (relative to the home directory) with their contents into `fs`. */
function seed(fs: MemFs, files: Record<string, string | Uint8Array>): MemFs {
  let i = 0;
  for (const [rel, data] of Object.entries(files)) {
    const p = join(fs.home, rel);
    for (let dir = parent(p); dir && !fs.nodes.has(dir); dir = parent(dir))
      fs.nodes.set(dir, { kind: 'dir', size: 0, modified: Date.now(), mode: 0o755 });
    const content = typeof data === 'string' ? encoder.encode(data) : data;
    fs.nodes.set(p, {
      kind: 'file',
      size: content.length,
      modified: Date.now() - ++i * 600_000,
      mode: rel.endsWith('.sh') ? 0o755 : 0o644,
      content,
    });
  }
  return fs;
}

const localFs = build('/home/you', {
  Documents: null,
  'Documents/notes.md': 2_310,
  'Documents/budget.xlsx': 48_120,
  Downloads: null,
  Projects: null,
  'Projects/site': null,
  'Projects/site/index.html': 5_400,
  'Projects/site/style.css': 1_980,
  // A project with many kinds of files (their icons); sizes only, no contents.
  'Projects/kit/.github/workflows/ci.yml': 1_240,
  'Projects/kit/.vscode/settings.json': 310,
  'Projects/kit/docs/guide.md': 4_200,
  'Projects/kit/public/favicon.ico': 15_086,
  'Projects/kit/public/hero.webp': 84_000,
  'Projects/kit/scripts/release.sh': 980,
  'Projects/kit/src/components/Button.tsx': 2_100,
  'Projects/kit/src/lib/format.ts': 1_450,
  'Projects/kit/src/lib/format.test.ts': 1_800,
  'Projects/kit/src/types.d.ts': 640,
  'Projects/kit/src/main.rs': 3_300,
  'Projects/kit/src/server.py': 2_700,
  'Projects/kit/src/worker.go': 2_050,
  'Projects/kit/src/Redirects.kt': 1_120,
  'Projects/kit/src/theme.scss': 1_100,
  'Projects/kit/src/schema.graphql': 890,
  'Projects/kit/src/queries.sql': 1_320,
  'Projects/kit/tests': null,
  'Projects/kit/.env.local': 120,
  'Projects/kit/.gitignore': 210,
  'Projects/kit/.editorconfig': 180,
  'Projects/kit/Cargo.toml': 620,
  'Projects/kit/Cargo.lock': 48_000,
  'Projects/kit/CHANGELOG.md': 2_200,
  'Projects/kit/Dockerfile': 740,
  'Projects/kit/LICENSE': 35_000,
  'Projects/kit/Makefile': 900,
  'Projects/kit/README.md': 5_100,
  'Projects/kit/config.toml': 430,
  'Projects/kit/eslint.config.js': 820,
  'Projects/kit/package.json': 1_300,
  'Projects/kit/pnpm-lock.yaml': 120_000,
  'Projects/kit/requirements.txt': 160,
  'Projects/kit/server.pem': 1_700,
  'Projects/kit/tsconfig.json': 560,
  'Projects/kit/vite.config.ts': 700,
  'Projects/kit/kit.db': 98_304,
  'Projects/kit/notes.txt': 400,
  'Projects/kit/release.tar.gz': 2_400_000,
  '.bashrc': 3_771,
  'deploy.sh': 812,
  'photo.jpg': 1_482_000,
  'report.pdf': 220_000,
  'Videos/demo.mp4': 1_048_576,
  'Music/theme.mp3': 524_288,
});
seed(localFs, {
  ...LOCAL_FILES,
  ...Object.fromEntries(Object.entries(LOCAL_BINARY).map(([k, v]) => [k, fromBase64(v)])),
});
// A system file the user may read but not write (saving it needs sudo).
localFs.nodes.set('/etc', { kind: 'dir', size: 0, modified: Date.now(), mode: 0o755 });
localFs.nodes.set('/tmp', { kind: 'dir', size: 0, modified: Date.now(), mode: 0o1777 });
{
  const content = encoder.encode('127.0.0.1 localhost\n::1 localhost\n');
  localFs.nodes.set('/etc/hosts', {
    kind: 'file',
    size: content.length,
    modified: Date.now() - 86_400_000,
    mode: 0o644,
    content,
  });
}

/** Whether the mock user may not write `path` (system folders are root's). */
function readOnlyForUser(path: string): boolean {
  return /^\/(etc|usr|bin|sbin|var\/lib)(\/|$)/.test(path);
}

const remotes = new Map<string, MemFs>();

function remoteFs(): MemFs {
  const fs = build('/home/deploy', {
    app: null,
    'app/config.yml': 1_204,
    'app/server.js': 18_900,
    logs: null,
    'logs/access.log': 3_400_000,
    'logs/error.log': 92_000,
    releases: null,
    backups: null,
    '.profile': 807,
    'deploy.sh': 640,
    'run.sh': 212,
    'docker-compose.yml': 2_150,
    'README.md': 4_096,
  });
  return seed(fs, {
    ...REMOTE_FILES,
    ...Object.fromEntries(Object.entries(REMOTE_BINARY).map(([k, v]) => [k, fromBase64(v)])),
  });
}

/**
 * A container's files, the same for each container (by what names it): a few system files, an
 * app and root's home. Its home is `/` (the mock's containers run as root without a `HOME`).
 */
function containerFs(label: string): MemFs {
  const fs = build('/', {
    app: null,
    'app/requirements.txt': 64,
    etc: null,
    'etc/os-release': 382,
    root: null,
    tmp: null,
    var: null,
    'var/log': null,
  });
  seed(fs, {
    'etc/hostname': `${label}\n`,
    'app/main.py': [
      'from http.server import BaseHTTPRequestHandler, HTTPServer',
      '',
      '',
      'class Hello(BaseHTTPRequestHandler):',
      '    def do_GET(self):',
      '        self.send_response(200)',
      '        self.end_headers()',
      "        self.wfile.write(b'hello from the container\\n')",
      '',
      '',
      "if __name__ == '__main__':",
      "    HTTPServer(('', 8000), Hello).serve_forever()",
      '',
    ].join('\n'),
    'root/.bashrc': "PS1='\\u@\\h:\\w\\$ '\n",
  });
  return fs;
}

function fsOf(source: Source): MemFs {
  if (source.type === 'local') return localFs;
  if (source.type === 'container') {
    const c = source.container;
    const key = `container:${JSON.stringify([source.place, c.runtime, c.target, c.context ?? null, c.namespace ?? null, c.container ?? null])}`;
    let fs = remotes.get(key);
    if (!fs) {
      fs = containerFs(c.label);
      remotes.set(key, fs);
    }
    return fs;
  }
  // A terminal session's own channel: a remote file system of its own.
  const key = source.type === 'session' ? `session:${source.sessionId}` : source.hostId;
  let fs = remotes.get(key);
  if (!fs) {
    fs = remoteFs();
    remotes.set(key, fs);
  }
  return fs;
}

function modeString(kind: Kind, mode: number): string {
  let s = kind === 'dir' ? 'd' : '-';
  for (const shift of [6, 3, 0]) {
    const b = (mode >> shift) & 7;
    s += `${b & 4 ? 'r' : '-'}${b & 2 ? 'w' : '-'}${b & 1 ? 'x' : '-'}`;
  }
  return s;
}

function children(fs: MemFs, dir: string): string[] {
  return [...fs.nodes.keys()].filter((p) => p !== dir && parent(p) === dir);
}

function subtree(fs: MemFs, root: string): string[] {
  return [...fs.nodes.keys()].filter((p) => inside(root, p));
}

function uniquePath(fs: MemFs, path: string): string {
  const name = base(path);
  const dir = parent(path) ?? '/';
  const dot = name.lastIndexOf('.');
  for (let n = 1; ; n++) {
    const candidate = join(
      dir,
      dot > 0 ? `${name.slice(0, dot)} (${String(n)})${name.slice(dot)}` : `${name} (${String(n)})`,
    );
    if (!fs.nodes.has(candidate)) return candidate;
  }
}

function statDir(fs: MemFs, path: string): string {
  const p = norm(path);
  const node = fs.nodes.get(p);
  if (!node) throw fail('internal', `not found: ${p}`);
  if (node.kind !== 'dir') throw fail('internal', `not a directory: ${p}`);
  return p;
}

/** A file or folder dropped from the OS that the fake local disk does not have. */
function synthesize(path: string): Map<string, Node> {
  const now = Date.now();
  const out = new Map<string, Node>();
  const name = base(path);
  if (/\.[^.]+$/.test(name)) {
    out.set('', { kind: 'file', size: 24_576, modified: now, mode: 0o644 });
  } else {
    out.set('', { kind: 'dir', size: 0, modified: now, mode: 0o755 });
    out.set('/readme.md', { kind: 'file', size: 1_024, modified: now, mode: 0o644 });
    out.set('/data.csv', { kind: 'file', size: 8_192, modified: now, mode: 0o644 });
  }
  return out;
}

/** Relative snapshot of `root` (key `''` is the root itself). */
function snapshot(fs: MemFs, root: string, allowSynthetic: boolean): Map<string, Node> {
  const p = root.includes('\\') ? root : norm(root);
  if (!fs.nodes.has(p)) {
    if (allowSynthetic) return synthesize(root);
    throw fail('internal', `not found: ${root}`);
  }
  const out = new Map<string, Node>();
  for (const k of subtree(fs, p)) {
    const node = fs.nodes.get(k);
    if (node) out.set(k.slice(p.length), { ...node });
  }
  return out;
}

const transfers: MockTransfer[] = [];
let nextTransfer = 1;
const timers = new Map<string, number[]>();

function applyCopy(snap: Map<string, Node>, dst: MemFs, dest: string, conflict: string): void {
  const rootNode = snap.get('');
  if (!rootNode) return;
  let root = dest;
  const existing = dst.nodes.get(root);
  if (existing) {
    if (conflict === 'skip') return;
    if (conflict !== 'overwrite') root = uniquePath(dst, root);
    else if (existing.kind !== rootNode.kind) throw fail('internal', `type mismatch: ${root}`);
  }
  for (const [rel, node] of [...snap.entries()].sort(([a], [b]) => a.length - b.length)) {
    const p = `${root}${rel}`;
    const there = dst.nodes.get(p);
    if (there && node.kind === 'dir') continue;
    dst.nodes.set(p, { ...node, modified: Date.now() });
  }
}

/** The place of a transfer's end, as the core's `place_key` names it. */
function placeKey(source: Source): string {
  switch (source.type) {
    case 'local':
      return 'local';
    case 'remote':
      return `host:${source.hostId}`;
    case 'session':
      return `session:${source.sessionId}`;
    case 'container':
      return `container:${containerKey(source)}`;
  }
}

/** Tells every window that the queue changed, as the core does (not for progress). */
function transfersChanged(): void {
  void emit('sftp://transfers', null);
}

function startTransfer(from: Source, path: string, to: Source, toDir: string, conflict: string) {
  const src = fsOf(from);
  const dst = fsOf(to);
  const snap = snapshot(src, path, from.type === 'local');
  const total = [...snap.values()].reduce((n, x) => n + x.size, 0);
  const dest = join(statDir(dst, toDir), base(path));
  const t: MockTransfer = {
    id: String(nextTransfer++),
    name: base(path),
    state: 'queued',
    done: 0,
    total,
    rate: 0,
    error: null,
    sourcePath: norm(path),
    destinationPath: dest,
    fromPlace: placeKey(from),
    toPlace: placeKey(to),
  };
  transfers.push(t);
  transfersChanged();
  const steps = [
    window.setTimeout(() => {
      t.state = 'running';
      t.done = Math.round(total / 2);
      t.rate = Math.max(1, total);
      transfersChanged();
    }, 250),
    window.setTimeout(() => {
      try {
        applyCopy(snap, dst, dest, conflict);
        t.state = 'done';
        t.done = total;
      } catch (e) {
        t.state = 'failed';
        t.error = (e as { message?: string }).message ?? 'failed';
      }
      transfersChanged();
    }, 900),
  ];
  timers.set(t.id, steps);
  return t.id;
}

function relocate(fs: MemFs, from: string, to: string): void {
  for (const k of subtree(fs, from)) {
    const node = fs.nodes.get(k);
    fs.nodes.delete(k);
    if (node) fs.nodes.set(`${to}${k.slice(from.length)}`, node);
  }
}

function moveInto(fs: MemFs, paths: string[], toDir: string, conflict: string) {
  const dir = statDir(fs, toDir);
  const sources = paths.map(norm);
  if (sources.some((p) => inside(p, dir)))
    throw fail('invalid', 'a folder cannot be moved into itself');
  let moved = 0;
  const skipped: string[] = [];
  const failed: string[] = [];
  for (const src of sources) {
    if (!fs.nodes.has(src)) {
      failed.push(`${src}: not found`);
      continue;
    }
    if (parent(src) === dir) {
      skipped.push(src);
      continue;
    }
    let dest = join(dir, base(src));
    if (fs.nodes.has(dest)) {
      if (conflict !== 'keepBoth') {
        skipped.push(src);
        continue;
      }
      dest = uniquePath(fs, dest);
    }
    relocate(fs, src, dest);
    moved++;
  }
  return { moved, skipped, failed };
}

/** A file's bytes: its content, or generated bytes (`size` of them, at most 4 MiB). */
function bytesOf(node: Node, path: string): Uint8Array {
  if (node.content) return node.content;
  const n = Math.min(node.size, 4 * 1024 * 1024);
  const out = new Uint8Array(n);
  let x = 7;
  for (let i = 0; i < path.length; i++) x = (x * 31 + path.charCodeAt(i)) >>> 0;
  for (let i = 0; i < n; i++) {
    x = (x * 1_103_515_245 + 12_345) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

const versionOf = (n: Node) => `${String(n.size)}:${String(n.modified)}`;

function fileNode(fs: MemFs, path: string): Node {
  const node = fs.nodes.get(norm(path));
  if (!node) throw fail('notFound', `not found: ${path}`);
  return node;
}

function entryOf(p: string, n: Node) {
  return {
    name: base(p),
    path: p,
    kind: n.kind,
    size: n.kind === 'file' ? n.size : null,
    modified: n.modified,
    permissions: modeString(n.kind, n.mode),
    mode: n.mode,
    hidden: base(p).startsWith('.'),
  };
}

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  pdf: 'application/pdf',
};
const mediaUrls = new Map<string, string>();

const stages = new Map<string, string>();
let nextStage = 1;

// --- A git repository: `~/Projects/site` on branch `main` -------------------------------------

const REPO = join(localFs.home, 'Projects/site');
const decoder = new TextDecoder();
const textOf = (p: string) => {
  const n = localFs.nodes.get(p);
  return n?.kind === 'file' ? decoder.decode(bytesOf(n, p)) : null;
};
/** Committed (HEAD) and staged (index) text of the repository's files, by absolute path. */
const head = new Map<string, string>();
const staged = new Map<string, string>();
for (const p of subtree(localFs, REPO)) {
  const t = textOf(p);
  if (t !== null && !p.endsWith('/TODO.md')) head.set(p, t);
}
{
  // app.ts: `summary` was added and a field renamed since the last commit (not staged).
  const app = join(REPO, 'app.ts');
  const now = head.get(app) ?? '';
  head.set(
    app,
    now
      .replace('  latencyMs: number;\n', '  latency: number;\n')
      .replace(/\nexport function summary[\s\S]*$/, ''),
  );
  // style.css: a staged change (a rule was added and `git add`ed).
  const css = join(REPO, 'style.css');
  const cssNow = head.get(css) ?? '';
  head.set(css, cssNow.replace(/\n\.title \{[\s\S]*$/, ''));
}
for (const [p, t] of head) staged.set(p, p.endsWith('/style.css') ? (textOf(p) ?? t) : t);

type Change = 'modified' | 'added' | 'deleted' | 'untracked';

function gitFiles() {
  const files: {
    path: string;
    origPath: null;
    staged: Change | null;
    unstaged: Change | null;
    conflict: GitConflict | null;
  }[] = [];
  const paths = new Set([
    ...head.keys(),
    ...staged.keys(),
    ...subtree(localFs, REPO).filter((p) => localFs.nodes.get(p)?.kind === 'file'),
  ]);
  for (const p of [...paths].sort()) {
    if (mockOp?.conflicts.has(p)) {
      files.push({
        path: p.slice(REPO.length + 1),
        origPath: null,
        staged: null,
        unstaged: 'conflicted' as Change,
        conflict: 'bothModified',
      });
      continue;
    }
    const h = head.get(p);
    const i = staged.get(p);
    const w = textOf(p);
    const s: Change | null =
      h === i ? null : h === undefined ? 'added' : i === undefined ? 'deleted' : 'modified';
    const u: Change | null =
      i === undefined
        ? w === null
          ? null
          : 'untracked'
        : w === null
          ? 'deleted'
          : w === i
            ? null
            : 'modified';
    if (s || u)
      files.push({
        path: p.slice(REPO.length + 1),
        origPath: null,
        staged: s,
        unstaged: u,
        conflict: null,
      });
  }
  return files;
}

/** The repository's commits, newest first, with the text of every file in them. */
interface MockCommit {
  commit: string;
  author: string;
  email: string;
  /** Seconds since 1970. */
  time: number;
  subject: string;
  texts: Map<string, string>;
}
const NOT_COMMITTED = '0'.repeat(40);
const hexHash = (seed: string) => {
  let x = 2_166_136_261;
  let out = '';
  for (let i = 0; out.length < 40; i++) {
    x = Math.imul(x ^ (seed.charCodeAt(i % seed.length) + i), 16_777_619) >>> 0;
    out += (x >>> 28).toString(16);
  }
  return out;
};
const nowSec = Math.floor(Date.now() / 1000);
const commits: MockCommit[] = [
  {
    commit: `3f2c1ab${hexHash('second').slice(7)}`,
    author: 'Ada Lovelace',
    email: 'ada@example.com',
    time: nowSec - 2 * 86_400,
    subject: 'Show the uptime of every check',
    texts: new Map(head),
  },
  {
    commit: hexHash('first'),
    author: 'Grace Hopper',
    email: 'grace@example.com',
    time: nowSec - 30 * 86_400,
    subject: 'Start the status page',
    // The first version: without the last line of each file.
    texts: new Map([...head].map(([p, t]) => [p, t.replace(/[^\n]*\n?$/, '')])),
  },
];
let mockCommits = 0;

/** The absolute path of `rel` (relative to the repository root, `/` separators). */
const repoPath = (rel: string) => norm(join(REPO, rel.replace(/\/$/, '')));

function checkRepo(a: Record<string, unknown>): void {
  if ((a.source as Source).type !== 'local' || norm(a.root as string) !== REPO)
    throw fail('invalid', 'not a repository');
}

/** The files of the working tree at or below `p`. */
const filesAt = (p: string) =>
  subtree(localFs, p).filter((f) => localFs.nodes.get(f)?.kind === 'file');

function writeRepoFile(p: string, text: string): void {
  for (let d = parent(p); d && !localFs.nodes.has(d); d = parent(d))
    localFs.nodes.set(d, { kind: 'dir', size: 0, modified: Date.now(), mode: 0o755 });
  const old = localFs.nodes.get(p);
  const content = encoder.encode(text);
  localFs.nodes.set(p, {
    kind: 'file',
    size: content.length,
    modified: Math.max(Date.now(), (old?.modified ?? 0) + 1000),
    mode: old?.mode ?? 0o644,
    content,
  });
}

function sameMap(a: Map<string, string>, b: Map<string, string>): boolean {
  return a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);
}

/**
 * The repository's branches: `main` (checked out, one commit ahead of `origin/main`),
 * `feature/dark-mode` (changes `app.ts`, which has local changes: switching needs a stash),
 * `fix/typo` (changes `index.html`) and remote-only `origin/release/1.0`. Each keeps the text
 * of its last commit; the checked-out branch's is `head`.
 */
interface MockBranch {
  refname: string;
  upstream: string | null;
  ahead: number | null;
  time: number;
  tree: Map<string, string>;
}
const withText = (p: string, f: (t: string) => string) => {
  const tree = new Map(head);
  tree.set(join(REPO, p), f(tree.get(join(REPO, p)) ?? ''));
  return tree;
};
const darkMode = withText('app.ts', (t) => `${t}\nexport const theme = 'dark';\n`);
const typo = withText('index.html', (t) => t.replace('All systems operational', 'All systems go'));
const release = withText('package.json', (t) => t.replace('"1.0.0"', '"1.0.1"'));
const mockBranches: MockBranch[] = [
  {
    refname: 'refs/heads/main',
    upstream: 'origin/main',
    ahead: 1,
    time: nowSec - 2 * 86_400,
    tree: head,
  },
  {
    refname: 'refs/heads/fix/typo',
    upstream: null,
    ahead: null,
    time: nowSec - 5 * 86_400,
    tree: typo,
  },
  {
    refname: 'refs/heads/feature/dark-mode',
    upstream: 'origin/feature/dark-mode',
    ahead: 0,
    time: nowSec - 9 * 86_400,
    tree: darkMode,
  },
  {
    refname: 'refs/remotes/origin/main',
    upstream: null,
    ahead: null,
    time: nowSec - 3 * 86_400,
    tree: new Map(head),
  },
  {
    refname: 'refs/remotes/origin/feature/dark-mode',
    upstream: null,
    ahead: null,
    time: nowSec - 9 * 86_400,
    tree: new Map(darkMode),
  },
  {
    refname: 'refs/remotes/origin/release/1.0',
    upstream: null,
    ahead: null,
    time: nowSec - 20 * 86_400,
    tree: release,
  },
];
let currentRef = 'refs/heads/main';
let stashes = 0;

const shortRef = (r: string) => r.replace(/^refs\/(heads|remotes)\//, '');
const currentBranch = () => mockBranches.find((b) => b.refname === currentRef);

/** Checks out `target` as git does: refused when local changes would be overwritten. */
function checkout(target: MockBranch, refname: string): void {
  const now = new Map(head);
  const changed = [...new Set([...now.keys(), ...target.tree.keys()])].filter(
    (p) => now.get(p) !== target.tree.get(p),
  );
  const blocked = changed.filter((p) => {
    const h = now.get(p);
    const w = textOf(p);
    return h === undefined ? w !== null : w !== h || staged.get(p) !== h;
  });
  if (blocked.length > 0)
    throw fail(
      'conflict',
      `git switch: error: Your local changes to the following files would be overwritten by checkout:\n${blocked
        .map((p) => p.slice(REPO.length + 1))
        .join(
          '\n',
        )}\nPlease commit your changes or stash them before you switch branches.\nAborting`,
    );
  for (const p of changed) {
    const t = target.tree.get(p);
    if (t === undefined) {
      localFs.nodes.delete(p);
      staged.delete(p);
    } else {
      writeRepoFile(p, t);
      staged.set(p, t);
    }
  }
  const cur = currentBranch();
  if (cur) cur.tree = now;
  head.clear();
  for (const [k, v] of target.tree) head.set(k, v);
  let branch = mockBranches.find((b) => b.refname === refname);
  if (!branch) {
    branch = { refname, upstream: null, ahead: null, time: target.time, tree: head };
    mockBranches.unshift(branch);
  }
  branch.tree = head;
  currentRef = refname;
}

/**
 * `git_repo_code` for the mock repository: it has hooks (husky-like) and no filters; they run
 * once its folder is in `trusted` (the language servers' settings).
 */
export function mockRepoCode(a: Record<string, unknown>, trusted: readonly string[]) {
  const local = (a.source as Source).type === 'local';
  const root = norm(a.root as string);
  const isTrusted = local && trusted.some((t) => inside(norm(t), root));
  return {
    trusted: isTrusted,
    canTrust: local,
    hooks: root === REPO ? ['commit-msg', 'pre-commit'] : [],
    filters: [],
  };
}

// --- Cloning ---------------------------------------------------------------------------------

/** The files of a cloned repository; those of a URL with `lfs` use a git filter. */
function clonedFiles(url: string): { files: Record<string, string>; filtered: string[] } {
  const files: Record<string, string> = {
    'README.md': '# Tools\n\nScripts for the team.\n',
    'src/main.ts': 'export const answer = 42;\n',
  };
  const filtered = url.includes('lfs') ? ['assets/logo.psd', 'assets/intro.mp4'] : [];
  for (const f of filtered) files[f] = `binary ${f}\n`;
  return { files, filtered };
}

/** Clones of URLs with `lfs` that wait for their folder to be trusted, by folder. */
const unwritten = new Map<string, Record<string, string>>();

function writeClone(fs: MemFs, root: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    const p = join(root, rel);
    mkdirs(fs, parent(p) ?? root);
    const content = encoder.encode(text);
    fs.nodes.set(p, {
      kind: 'file',
      size: content.length,
      modified: Date.now(),
      mode: 0o644,
      content,
    });
  }
}

/**
 * `git_clone`: a URL with `missing` is not found; one with `lfs` has filtered files, written
 * only in a folder in `trusted`.
 */
export async function mockClone(a: Record<string, unknown>, trusted: readonly string[]) {
  const source = a.source as Source;
  const fs = fsOf(source);
  const url = (a.url as string).trim();
  const at = norm(a.parent as string);
  const name = a.name as string;
  if (fs.nodes.get(at)?.kind !== 'dir') throw fail('notFound', `there is no folder ${at}`);
  const root = join(at, name);
  if (fs.nodes.has(root)) throw fail('conflict', `there is already a folder named “${name}” here`);
  await netProgress(a, ['Receiving objects', 'Resolving deltas']);
  if (url.includes('missing'))
    throw fail(
      'internal',
      `git clone: remote: Repository not found.\nfatal: repository '${url}' not found`,
    );
  mkdirs(fs, root);
  const { files, filtered } = clonedFiles(url);
  const isTrusted = source.type === 'local' && trusted.some((t) => inside(norm(t), root));
  if (filtered.length && !isTrusted) {
    unwritten.set(root, files);
    return { root, checkedOut: false, filtered: filtered.length, filteredPaths: filtered };
  }
  writeClone(fs, root, files);
  return { root, checkedOut: true, filtered: 0, filteredPaths: [] };
}

/** `git_clone_checkout`: writes a clone's files once its folder is trusted. */
export async function mockCloneCheckout(a: Record<string, unknown>, trusted: readonly string[]) {
  const source = a.source as Source;
  const root = norm(a.root as string);
  if (!(source.type === 'local' && trusted.some((t) => inside(norm(t), root))))
    throw fail('unsupported', 'the folder is not trusted: its git filters do not run');
  const files = unwritten.get(root);
  if (!files) return null;
  await netProgress(a, ['Downloading LFS objects']);
  writeClone(fsOf(source), root, files);
  unwritten.delete(root);
  return null;
}

// --- Remotes: `origin` has a commit on main that was not fetched yet --------------------------

interface MockRemote {
  name: string;
  url: string;
}
const mockRemotes: MockRemote[] = [{ name: 'origin', url: 'https://github.com/you/site.git' }];
/** origin/main's commit that main lacks: on the remote, fetched, or pulled. */
let incoming: 'remote' | 'fetched' | 'pulled' = 'remote';
/** Whether git asked for (and got) the GitHub credentials once. */
let signedIn = false;
/** Operations stopped with `git_stop`. */
const stoppedOps = new Set<string>();
const promptWaiters = new Map<string, (response: unknown) => void>();
let promptSeq = 0;

/** `prompt_respond`: answers a question the mock's git asked. */
export function mockPromptRespond(id: string, response: unknown): void {
  promptWaiters.get(id)?.(response);
  promptWaiters.delete(id);
}

function behindOf(b: MockBranch): number | null {
  if (!b.upstream) return null;
  return b.refname === 'refs/heads/main' && incoming === 'fetched' ? 1 : 0;
}

interface NetChannel {
  onmessage: (e: unknown) => void;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Sends `phases` as git's progress, slowly enough to be seen (and stopped). */
async function netProgress(a: Record<string, unknown>, phases: string[]): Promise<void> {
  const ch = a.events as NetChannel;
  const op = a.op as string;
  for (const phase of phases) {
    for (const percent of [0, 25, 50, 75, 100]) {
      if (stoppedOps.delete(op)) throw fail('cancelled', 'stopped');
      ch.onmessage({ type: 'progress', phase, percent });
      await sleep(120);
    }
  }
  if (stoppedOps.delete(op)) throw fail('cancelled', 'stopped');
}

/** Asks for the GitHub user name and password once, as git's askpass does. */
async function askCredentials(): Promise<void> {
  if (signedIn) return;
  const questions: [string, boolean][] = [
    ["Username for 'https://github.com': ", true],
    ["Password for 'https://you@github.com': ", false],
  ];
  for (const [text, echo] of questions) {
    const promptId = `git-ask-${String(++promptSeq)}`;
    const answered = new Promise((r) => promptWaiters.set(promptId, r));
    void emit('prompt://request', {
      event: {
        type: 'auth',
        promptId,
        target: 'site',
        origin: 'program',
        name: '',
        instructions: '',
        prompts: [{ text, echo }],
      },
    });
    const r = (await answered) as { answers?: string[] | null };
    if (!r.answers?.[0])
      throw fail(
        'internal',
        "git push: fatal: could not read Username for 'https://github.com': terminal prompts disabled",
      );
  }
  signedIn = true;
}

const remoteHandlers: Record<string, Handler> = {
  git_remotes: (a) => {
    checkRepo(a);
    return mockRemotes.map((r) => ({ name: r.name, url: r.url, pushUrl: null }));
  },
  git_remote_add: (a) => {
    checkRepo(a);
    const name = a.name as string;
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(name)) throw fail('invalid', 'invalid remote name');
    if (mockRemotes.some((r) => r.name === name))
      throw fail('conflict', `a remote named ${name} exists`);
    mockRemotes.push({ name, url: a.url as string });
    return null;
  },
  git_remote_rename: (a) => {
    checkRepo(a);
    const from = a.from as string;
    const to = a.to as string;
    const r = mockRemotes.find((x) => x.name === from);
    if (!r) throw fail('notFound', `no remote named ${from}`);
    if (mockRemotes.some((x) => x.name === to))
      throw fail('conflict', `a remote named ${to} exists`);
    r.name = to;
    // As git does: its remote-tracking branches move, and the branches following them too.
    for (const b of mockBranches) {
      if (b.refname.startsWith(`refs/remotes/${from}/`))
        b.refname = `refs/remotes/${to}/${b.refname.slice(`refs/remotes/${from}/`.length)}`;
      if (b.upstream?.startsWith(`${from}/`))
        b.upstream = `${to}/${b.upstream.slice(from.length + 1)}`;
    }
    return null;
  },
  git_remote_remove: (a) => {
    checkRepo(a);
    const name = a.name as string;
    const i = mockRemotes.findIndex((r) => r.name === name);
    if (i < 0) throw fail('notFound', `no remote named ${name}`);
    mockRemotes.splice(i, 1);
    // As git does: its remote-tracking branches go, and branches no longer follow them.
    for (let k = mockBranches.length - 1; k >= 0; k--) {
      const b = mockBranches[k];
      if (!b) continue;
      if (b.refname.startsWith(`refs/remotes/${name}/`)) mockBranches.splice(k, 1);
      else if (b.upstream?.startsWith(`${name}/`)) {
        b.upstream = null;
        b.ahead = null;
      }
    }
    return null;
  },
  git_fetch: async (a) => {
    checkRepo(a);
    await netProgress(a, ['Counting objects', 'Receiving objects']);
    if (incoming === 'remote') incoming = 'fetched';
    return null;
  },
  git_pull: async (a) => {
    checkRepo(a);
    const b = currentBranch();
    if (!b?.upstream) throw fail('notFound', 'the branch has no upstream branch: publish it first');
    await netProgress(a, ['Receiving objects']);
    const updated = b.refname === 'refs/heads/main' && incoming !== 'pulled';
    if (updated) {
      const p = join(REPO, 'CHANGELOG.md');
      const text = '# Changelog\n\n- Status page shows response times.\n';
      writeRepoFile(p, text);
      head.set(p, text);
      staged.set(p, text);
      commits.unshift({
        commit: hexHash('incoming'),
        author: 'Grace Hopper',
        email: 'grace@example.com',
        time: nowSec - 3600,
        subject: 'Add a changelog',
        texts: new Map(head),
      });
      incoming = 'pulled';
    }
    return { updated, conflicts: [], rebased: a.mode === 'rebase', stashKept: false };
  },
  git_push: async (a) => {
    checkRepo(a);
    const b = currentBranch();
    if (!b?.upstream) throw fail('notFound', 'the branch has no upstream branch: publish it first');
    await askCredentials();
    await netProgress(a, ['Writing objects']);
    if (b.refname === 'refs/heads/main' && incoming !== 'pulled' && !a.force)
      return { rejected: 'behind' };
    b.ahead = 0;
    return { rejected: null };
  },
  git_publish: async (a) => {
    checkRepo(a);
    const b = currentBranch();
    if (!b) throw fail('invalid', 'HEAD is detached: switch to a branch first');
    const remote = a.remote as string;
    if (!mockRemotes.some((r) => r.name === remote))
      throw fail('notFound', `no remote named ${remote}`);
    await askCredentials();
    await netProgress(a, ['Writing objects']);
    const short = shortRef(b.refname);
    b.upstream = `${remote}/${short}`;
    b.ahead = 0;
    if (!mockBranches.some((x) => x.refname === `refs/remotes/${remote}/${short}`))
      mockBranches.push({
        refname: `refs/remotes/${remote}/${short}`,
        upstream: null,
        ahead: null,
        time: b.time,
        tree: new Map(b.tree),
      });
    return { rejected: null };
  },
  git_stop: (a) => {
    stoppedOps.add(a.op as string);
    return null;
  },
};

// --- Merging and rebasing: `fix/typo` goes in cleanly, `feature/dark-mode` conflicts in app.ts -

interface MockOp {
  kind: 'merge' | 'rebase';
  message: string;
  /** Files with conflicts (absolute paths). */
  conflicts: Set<string>;
  /** What to put back on abort: the commit's, the index's and the files' texts. */
  head: Map<string, string>;
  staged: Map<string, string>;
  files: Map<string, string | null>;
  /** The texts the operation brings in. */
  theirs: Map<string, string>;
  /** The versions of the conflicted files: the common base and ours. */
  base: Map<string, string>;
  ours: Map<string, string>;
  /** What ours and theirs are called. */
  names: [string, string];
  /** Local changes stashed by --autostash, put back when the operation ends. */
  kept: Map<string, string | null>;
}
let mockOp: MockOp | null = null;

/** Takes the local changes away (a stash), returning them to put back. */
function stashAway(): Map<string, string | null> {
  const kept = new Map<string, string | null>();
  for (const f of gitFiles()) {
    const p = repoPath(f.path);
    kept.set(p, textOf(p));
    const h = head.get(p);
    if (h === undefined) localFs.nodes.delete(p);
    else writeRepoFile(p, h);
    if (h === undefined) staged.delete(p);
    else staged.set(p, h);
  }
  return kept;
}

/** Merges or rebases onto branch `refname`, as git would (see the section). */
function integrate(a: Record<string, unknown>, kind: 'merge' | 'rebase') {
  checkRepo(a);
  if (mockOp) throw fail('internal', `git ${kind}: fatal: You have not concluded your merge.`);
  const target = mockBranches.find((b) => b.refname === a.target);
  if (!target) throw fail('notFound', `there is no branch ${String(a.target)}`);
  const name = shortRef(target.refname);
  const changed = [...new Set([...head.keys(), ...target.tree.keys()])].filter(
    (p) => head.get(p) !== target.tree.get(p),
  );
  if (changed.length === 0) return { updated: false, conflicts: [], stopped: false };
  if (gitFiles().length > 0 && !a.autostash)
    throw fail('conflict', 'your local changes would be overwritten');
  const kept = a.autostash ? stashAway() : new Map<string, string | null>();
  const before = { head: new Map(head), staged: new Map(staged) };
  if (name.endsWith('dark-mode')) {
    const p = join(REPO, 'app.ts');
    // Both renamed `name` (main to `name` from `title`, the branch to `label`): a conflict. Main
    // also dropped the fetch option and the branch added the theme: those merge cleanly.
    const main = head.get(p) ?? '';
    const base = main
      .replace('  name: string;\n', '  title: string;\n')
      .replace(
        '  const res = await fetch(url);\n',
        "  const res = await fetch(url, { cache: 'no-store' });\n",
      );
    const branch = `${base.replace('  title: string;\n', '  label: string;\n')}\nexport const theme = 'dark';\n`;
    // A rebase replays main's commit onto the branch: the sides swap.
    const [ours, theirs] = kind === 'merge' ? [main, branch] : [branch, main];
    const theirsName =
      kind === 'merge' ? name : `${hexHash('main').slice(0, 7)} Rename the check's title`;
    const [oursLine, theirsLine] = [ours, theirs].map((t) =>
      t.split('\n').find((l) => /^ {2}(name|label): string;$/.test(l)),
    );
    const merged = `${main}\nexport const theme = 'dark';\n`.replace(
      '  name: string;\n',
      `<<<<<<< HEAD\n${oursLine ?? ''}\n=======\n${theirsLine ?? ''}\n>>>>>>> ${kind === 'merge' ? name : theirsName}\n`,
    );
    const files = new Map<string, string | null>([[p, textOf(p)]]);
    writeRepoFile(p, merged);
    mockOp = {
      kind,
      message: `Merge branch '${name}'\n\n# Conflicts:\n#\tapp.ts`,
      conflicts: new Set([p]),
      head: before.head,
      staged: before.staged,
      files,
      theirs: new Map([[p, theirs]]),
      base: new Map([[p, base]]),
      ours: new Map([[p, ours]]),
      names: [kind === 'merge' ? shortRef(currentRef) : name, theirsName],
      kept,
    };
    return { updated: false, conflicts: ['app.ts'], stopped: true };
  }
  for (const p of changed) {
    const t = target.tree.get(p);
    if (t === undefined) {
      localFs.nodes.delete(p);
      staged.delete(p);
      head.delete(p);
    } else {
      writeRepoFile(p, t);
      staged.set(p, t);
      head.set(p, t);
    }
  }
  commits.unshift({
    commit: hexHash(`${kind}:${name}:${String(mockCommits++)}`),
    author: 'You',
    email: 'you@example.com',
    time: Math.floor(Date.now() / 1000),
    subject: kind === 'merge' ? `Merge branch '${name}'` : (commits[0]?.subject ?? ''),
    texts: new Map(head),
  });
  putBack(kept);
  return { updated: true, conflicts: [], stopped: false };
}

/** Puts back the changes --autostash took away. */
function putBack(kept: Map<string, string | null>) {
  for (const [p, t] of kept) if (t !== null) writeRepoFile(p, t);
}

// --- The stash: what `git_stash_push` put away, newest first ----------------------------------

interface MockStash {
  commit: string;
  time: number;
  branch: string | null;
  message: string;
  /** Git made the message (none was given). */
  wip: boolean;
  base: string;
  untracked: string | null;
  files: { path: string; change: Change; untracked: boolean }[];
}
const mockStashes: MockStash[] = [];
/** The texts of the commits a stash is made of (its base, itself, its untracked files). */
const stashTexts = new Map<string, Map<string, string>>();
/** The texts of the commits `git_compare` named (where a branch left the base, and its tip). */
const compareTexts = new Map<string, Map<string, string>>();
/** The commit a branch has over the base it is compared with, per branch. */
const COMPARE_SUBJECTS: Record<string, string> = {
  'fix/typo': 'Fix a typo on the status page',
  'feature/dark-mode': 'Add a dark mode',
};

/** Lines of `b` that `a` does not have, and the other way round (enough for a mock). */
function lineCounts(a: string, b: string): { additions: number; deletions: number } {
  const was = a ? a.split('\n') : [];
  const now = b ? b.split('\n') : [];
  return {
    additions: now.filter((l) => !was.includes(l)).length,
    deletions: was.filter((l) => !now.includes(l)).length,
  };
}

/** Stash `a.index`, checked to still be `a.commit`. */
function stashAt(a: Record<string, unknown>): MockStash {
  const s = mockStashes.at(a.index as number);
  if (!s || s.commit !== a.commit)
    throw fail('conflict', 'the stashes changed meanwhile: look at the list again');
  return s;
}

const stashHandlers: Record<string, Handler> = {
  git_stash_push: (a) => {
    checkRepo(a);
    const withUntracked = a.untracked !== false;
    const files = gitFiles().filter((f) => withUntracked || f.unstaged !== 'untracked');
    if (files.length === 0) return null;
    stashes++;
    const commit = hexHash(`stash:${String(stashes)}`);
    const base = hexHash(`stash-base:${String(stashes)}`);
    const untracked = files.some((f) => f.unstaged === 'untracked')
      ? hexHash(`stash-untracked:${String(stashes)}`)
      : null;
    const before = new Map<string, string>();
    const after = new Map<string, string>();
    const loose = new Map<string, string>();
    const listed: MockStash['files'] = [];
    for (const f of files) {
      const p = repoPath(f.path);
      const text = textOf(p);
      if (f.unstaged === 'untracked') {
        if (text !== null) loose.set(p, text);
        listed.push({ path: f.path, change: 'untracked', untracked: true });
        localFs.nodes.delete(p);
        continue;
      }
      const h = head.get(p);
      if (h !== undefined) before.set(p, h);
      if (text !== null) after.set(p, text);
      const change = h === undefined ? 'added' : text === null ? 'deleted' : 'modified';
      listed.push({ path: f.path, change, untracked: false });
      if (h === undefined) {
        localFs.nodes.delete(p);
        staged.delete(p);
      } else {
        if (text !== h) writeRepoFile(p, h);
        staged.set(p, h);
      }
    }
    stashTexts.set(base, before);
    stashTexts.set(commit, after);
    if (untracked) stashTexts.set(untracked, loose);
    mockStashes.unshift({
      commit,
      time: Math.floor(Date.now() / 1000),
      branch: currentRef.startsWith('refs/heads/') ? shortRef(currentRef) : null,
      message:
        (a.message as string) ||
        `${commits[0]?.commit.slice(0, 7) ?? ''} ${commits[0]?.subject ?? ''}`,
      wip: !(a.message as string),
      base,
      untracked,
      files: listed,
    });
    return commit.slice(0, 7);
  },
  git_stashes: (a) => {
    checkRepo(a);
    return {
      stashes: mockStashes.map((s, index) => ({
        index,
        commit: s.commit,
        time: s.time,
        branch: s.branch,
        message: s.message,
        wip: s.wip,
      })),
      truncated: false,
    };
  },
  git_stash_show: (a) => {
    checkRepo(a);
    const s = mockStashes.find((x) => x.commit === a.commit);
    if (!s) throw fail('invalid', 'not a stash');
    return { base: s.base, untracked: s.untracked, files: s.files, truncated: false };
  },
  git_stash_apply: (a) => {
    checkRepo(a);
    const s = stashAt(a);
    const local = new Set(gitFiles().map((f) => repoPath(f.path)));
    const after = stashTexts.get(s.commit) ?? new Map<string, string>();
    const loose = s.untracked ? (stashTexts.get(s.untracked) ?? new Map<string, string>()) : null;
    for (const f of s.files) {
      const p = repoPath(f.path);
      if (local.has(p) || (f.untracked && textOf(p) !== null))
        throw fail(
          'conflict',
          'your local changes are in the way of the stash: commit or stash them first',
        );
    }
    for (const f of s.files) {
      const p = repoPath(f.path);
      const text = (f.untracked ? loose : after)?.get(p);
      if (text === undefined) localFs.nodes.delete(p);
      else writeRepoFile(p, text);
    }
    if (a.pop) mockStashes.splice(a.index as number, 1);
    return { conflicts: [], dropped: Boolean(a.pop) };
  },
  git_stash_drop: (a) => {
    checkRepo(a);
    stashAt(a);
    mockStashes.splice(a.index as number, 1);
    return null;
  },
  git_stash_clear: (a) => {
    checkRepo(a);
    stashAt({ index: 0, commit: a.newest });
    mockStashes.length = 0;
    return null;
  },
};

// --- Tags: `v0.9.0` (annotated) on the first commit; origin has it too ----------------------

interface MockTag {
  name: string;
  commit: string;
  annotated: boolean;
  message: string | null;
  time: number;
}
const firstCommit = commits.at(-1);
const mockTags: MockTag[] = firstCommit
  ? [
      {
        name: 'v0.9.0',
        commit: firstCommit.commit,
        annotated: true,
        message: 'First beta',
        time: firstCommit.time,
      },
    ]
  : [];
/** The tags origin has: name → commit. */
const remoteTags = new Map(mockTags.map((x) => [x.name, x.commit]));

const tagHandlers: Record<string, Handler> = {
  git_tags: (a) => {
    checkRepo(a);
    return { tags: [...mockTags].sort((x, y) => y.time - x.time), truncated: false };
  },
  git_tag_create: (a) => {
    checkRepo(a);
    const name = a.name as string;
    if (mockTags.some((x) => x.name === name))
      throw fail('conflict', `there is a tag named “${name}” already`);
    const target = a.target as string;
    const commit =
      target === 'HEAD' || target === currentRef
        ? (commits[0]?.commit ?? '')
        : hexHash(`branch:${target}`);
    const message = (a.message as string).trim();
    mockTags.push({
      name,
      commit,
      annotated: message !== '',
      message: message ? (message.split('\n')[0] ?? null) : null,
      time: Math.floor(Date.now() / 1000),
    });
    return null;
  },
  git_tag_delete: (a) => {
    checkRepo(a);
    const i = mockTags.findIndex((x) => x.name === a.name);
    if (i < 0) throw fail('notFound', `there is no tag “${String(a.name)}”`);
    mockTags.splice(i, 1);
    return null;
  },
  git_tag_push: async (a) => {
    checkRepo(a);
    const names = a.name === null ? mockTags.map((x) => x.name) : [a.name as string];
    await askCredentials();
    await netProgress(a, ['Writing objects']);
    for (const name of names) {
      const tag = mockTags.find((x) => x.name === name);
      if (!tag) throw fail('internal', `git push: error: src refspec ${name} does not match any`);
      const there = remoteTags.get(name);
      if (there !== undefined && there !== tag.commit)
        throw fail('conflict', `${String(a.remote)} has a tag named “${name}” already`);
      remoteTags.set(name, tag.commit);
    }
    return null;
  },
  git_tag_delete_remote: async (a) => {
    checkRepo(a);
    await askCredentials();
    await netProgress(a, ['Deleting']);
    remoteTags.delete(a.name as string);
    return null;
  },
};

// --- History: the commits above on the checked-out branch; with `all`, one commit of its own on
// every other branch, forked from the first commit -------------------------------------------

interface LogCommit {
  commit: string;
  parents: string[];
  author: string;
  email: string;
  time: number;
  subject: string;
  refs: { name: string; kind: 'head' | 'branch' | 'remote' | 'tag'; current: boolean }[];
  /** The text of every file in it. */
  texts: Map<string, string>;
}

/** The commits `git_log` lists, newest first (topological order: parents after children). */
function logCommits(all: boolean): LogCommit[] {
  const list: LogCommit[] = commits.map((c, i) => ({
    commit: c.commit,
    parents: commits[i + 1] ? [commits[i + 1]?.commit ?? ''] : [],
    author: c.author,
    email: c.email,
    time: c.time,
    subject: c.subject,
    refs: [],
    texts: c.texts,
  }));
  const tip = list[0];
  const fork = list[1] ?? tip;
  if (!tip || !fork) return [];
  const short = (ref: string) => ref.replace(/^refs\/(heads|remotes)\//, '');
  const upstream = mockBranches.find((b) => b.refname === currentRef)?.upstream ?? null;
  for (const b of mockBranches) {
    const name = short(b.refname);
    const kind = b.refname.startsWith('refs/remotes/') ? 'remote' : 'branch';
    const ref = { name, kind, current: b.refname === currentRef } as const;
    if (b.refname === currentRef) tip.refs.push(ref);
    else if (name === upstream) fork.refs.push(ref);
    else if (all) {
      // A branch and its remote-tracking branch share their commit.
      const own = name.replace(/^origin\//, '');
      const commit = hexHash(`branch:${own}`);
      let c = list.find((x) => x.commit === commit);
      if (!c) {
        c = {
          commit,
          parents: [fork.commit],
          author: 'Ada Lovelace',
          email: 'ada@example.com',
          time: b.time,
          subject: `Work on ${own}`,
          refs: [],
          texts: b.tree,
        };
        list.push(c);
      }
      c.refs.push(ref);
    }
  }
  for (const tag of mockTags) {
    const c = list.find((x) => x.commit === tag.commit);
    if (c) c.refs.push({ name: tag.name, kind: 'tag', current: false });
  }
  // Children before their parents, newest first otherwise.
  const rank = (c: LogCommit): number => {
    const parent = list.find((x) => x.commit === c.parents[0]);
    return parent ? rank(parent) + 1 : 0;
  };
  return list.sort((x, y) => rank(y) - rank(x) || y.time - x.time);
}

const historyHandlers: Record<string, Handler> = {
  // The current branch against a branch (a remote one, as pull requests compare): one commit
  // for what it changes, or the commit `main` is ahead of `origin/main` by.
  git_compare: (a) => {
    checkRepo(a);
    const baseRef = a.base as string;
    const base = mockBranches.find((b) => b.refname === baseRef);
    if (!base || a.head !== 'HEAD')
      throw fail('notFound', `${shortRef(baseRef)} is not in this repository`);
    const name = shortRef(currentRef);
    const paths = [...new Set([...base.tree.keys(), ...head.keys()])].sort();
    const files = paths.flatMap((p) => {
      const was = base.tree.get(p);
      const now = head.get(p);
      if (was === now) return [];
      const change = was === undefined ? 'added' : now === undefined ? 'deleted' : 'modified';
      return [
        {
          path: p.slice(REPO.length + 1),
          origPath: null,
          change,
          ...lineCounts(was ?? '', now ?? ''),
        },
      ];
    });
    const mergeBase = hexHash(`merge-base:${baseRef}`);
    const tip = hexHash(`compare:${name}`);
    compareTexts.set(mergeBase, base.tree);
    compareTexts.set(tip, new Map(head));
    const ahead = currentBranch()?.ahead ?? 0;
    const last = logCommits(false)[0];
    const commits =
      files.length === 0 && ahead === 0
        ? []
        : name === 'main' && last
          ? [{ ...last, refs: [] }]
          : [
              {
                commit: tip,
                parents: [mergeBase],
                author: 'Ada Lovelace',
                email: 'ada@example.com',
                time: nowSec - 3600,
                subject: COMPARE_SUBJECTS[name] ?? `Work on ${name}`,
                refs: [],
              },
            ];
    return {
      base: hexHash(`ref:${baseRef}`),
      head: tip,
      mergeBase,
      commits: commits.map((c) => ({
        commit: c.commit,
        parents: c.parents,
        author: c.author,
        email: c.email,
        time: c.time,
        subject: c.subject,
        refs: c.refs,
      })),
      moreCommits: false,
      files,
      truncated: false,
    };
  },
  git_log: (a) => {
    checkRepo(a);
    const all = logCommits(a.all as boolean);
    const skip = a.skip as number;
    const limit = a.limit as number;
    return {
      commits: all.slice(skip, skip + limit).map(({ texts: _, ...c }) => c),
      more: all.length > skip + limit,
    };
  },
  git_commit_show: (a) => {
    checkRepo(a);
    const all = logCommits(true);
    const c = all.find((x) => x.commit === a.commit);
    if (!c) throw fail('notFound', `there is no commit ${String(a.commit)}`);
    const before = all.find((x) => x.commit === c.parents[0])?.texts ?? new Map<string, string>();
    const paths = [...new Set([...before.keys(), ...c.texts.keys()])].sort();
    const files = paths.flatMap((p) => {
      const was = before.get(p);
      const now = c.texts.get(p);
      if (was === now) return [];
      const change = was === undefined ? 'added' : now === undefined ? 'deleted' : 'modified';
      return [{ path: p.slice(REPO.length + 1), origPath: null, change }];
    });
    return {
      commit: c.commit,
      parents: c.parents,
      author: c.author,
      email: c.email,
      time: c.time,
      committer: null,
      committerEmail: null,
      commitTime: c.time,
      message: `${c.subject}\n`,
      files,
      truncated: false,
    };
  },
};

const branchHandlers: Record<string, Handler> = {
  git_merge: (a) => integrate(a, 'merge'),
  git_rebase: (a) => integrate(a, 'rebase'),
  git_operation_step: (a) => {
    checkRepo(a);
    const op = mockOp;
    if (!op) throw fail('notFound', 'no merge or rebase is in progress');
    if (a.step === 'abort') {
      head.clear();
      for (const [k, v] of op.head) head.set(k, v);
      staged.clear();
      for (const [k, v] of op.staged) staged.set(k, v);
      for (const [p, t] of op.files) if (t !== null) writeRepoFile(p, t);
      mockOp = null;
      putBack(op.kept);
      return { updated: false, conflicts: [], stopped: false };
    }
    if (a.step === 'skip') {
      if (op.kind === 'merge') throw fail('invalid', 'a merge cannot skip: continue or abort it');
      for (const p of op.files.keys()) {
        const t = op.theirs.get(p) ?? '';
        writeRepoFile(p, t);
        staged.set(p, t);
        head.set(p, t);
      }
      mockOp = null;
      putBack(op.kept);
      return { updated: true, conflicts: [], stopped: false };
    }
    if (op.conflicts.size > 0)
      throw fail('conflict', 'resolve the conflicts and stage the files first');
    for (const [k, v] of staged) head.set(k, v);
    commits.unshift({
      commit: hexHash(`continue:${String(mockCommits++)}`),
      author: 'You',
      email: 'you@example.com',
      time: Math.floor(Date.now() / 1000),
      subject: op.message.split('\n')[0] ?? '',
      texts: new Map(head),
    });
    mockOp = null;
    putBack(op.kept);
    return { updated: true, conflicts: [], stopped: false };
  },
  git_branch_rename: (a) => {
    checkRepo(a);
    const from = mockBranches.find((b) => b.refname === `refs/heads/${String(a.from)}`);
    if (!from) throw fail('notFound', `there is no branch “${String(a.from)}”`);
    const to = `refs/heads/${String(a.to)}`;
    if (mockBranches.some((b) => b.refname === to))
      throw fail('conflict', `there is a branch named “${String(a.to)}” already`);
    if (currentRef === from.refname) currentRef = to;
    from.refname = to;
    return null;
  },
  git_branch_delete: (a) => {
    checkRepo(a);
    const refname = `refs/heads/${String(a.name)}`;
    if (refname === currentRef)
      throw fail('invalid', `“${String(a.name)}” is checked out: switch to another branch first`);
    const i = mockBranches.findIndex((b) => b.refname === refname);
    if (i < 0) throw fail('notFound', `there is no branch “${String(a.name)}”`);
    if (refname.endsWith('dark-mode') && !a.force)
      throw fail('conflict', `“${String(a.name)}” has commits that are not merged`);
    mockBranches.splice(i, 1);
    return null;
  },
  git_remote_branch_delete: async (a) => {
    checkRepo(a);
    const i = mockBranches.findIndex((b) => b.refname === a.refname);
    if (i < 0) throw fail('notFound', `${String(a.refname)} is not a branch of a remote`);
    await askCredentials();
    await netProgress(a, ['Deleting']);
    mockBranches.splice(i, 1);
    return { rejected: null };
  },
};

/** The repositories the app watches, by owner (`git_watch`). */
const gitWatched = new Map<string, string[]>();

const gitHandlers: Record<string, Handler> = {
  ...remoteHandlers,
  git_watch: (a) => {
    const roots = a.roots as string[];
    if (roots.length > 0) gitWatched.set(a.owner as string, roots);
    else gitWatched.delete(a.owner as string);
    return null;
  },
  git_watch_reset: () => {
    gitWatched.clear();
    return null;
  },
  git_status: (a) => {
    const source = a.source as Source;
    const p = norm(a.path as string);
    if (source.type !== 'local' || !inside(REPO, p)) return null;
    const b = currentBranch();
    return {
      root: REPO,
      branch: shortRef(currentRef),
      commit:
        currentRef === 'refs/heads/main'
          ? (commits[0]?.commit.slice(0, 7) ?? null)
          : hexHash(`${currentRef}:${String(mockCommits)}`).slice(0, 7),
      upstream: b?.upstream ?? null,
      ahead: b?.ahead ?? null,
      behind: b ? behindOf(b) : null,
      files: gitFiles(),
      truncated: false,
      operation: mockOp
        ? {
            kind: mockOp.kind,
            message: mockOp.kind === 'merge' ? mockOp.message : null,
            step: mockOp.kind === 'rebase' ? 1 : null,
            total: mockOp.kind === 'rebase' ? 1 : null,
            branch: mockOp.kind === 'rebase' ? shortRef(currentRef) : null,
          }
        : null,
    };
  },
  git_original: (a) => {
    const source = a.source as Source;
    const p = norm(a.path as string);
    if (source.type !== 'local' || !inside(REPO, p)) return null;
    return (a.rev === 'head' ? head.get(p) : staged.get(p)) ?? null;
  },
  git_original_at: (a) => {
    checkRepo(a);
    const id = a.commit as string;
    const stashed = stashTexts.get(id) ?? compareTexts.get(id);
    if (stashed) return stashed.get(repoPath(a.path as string)) ?? null;
    const c = logCommits(true).find((x) => x.commit.startsWith(id));
    if (!c) throw fail('internal', `git cat-file: not a valid object name ${id}`);
    return c.texts.get(repoPath(a.path as string)) ?? null;
  },
  git_log_file: (a) => {
    checkRepo(a);
    const p = repoPath(a.path as string);
    const rel = p.slice(REPO.length + 1);
    return commits
      .filter((c, i) => c.texts.has(p) && c.texts.get(p) !== commits[i + 1]?.texts.get(p))
      .slice(0, a.limit as number)
      .map((c) => ({
        commit: c.commit,
        author: c.author,
        email: c.email,
        time: c.time,
        subject: c.subject,
        path: rel,
      }));
  },
  git_blame: (a) => {
    checkRepo(a);
    const p = repoPath(a.path as string);
    const text = textOf(p);
    if (text === null || !head.has(p)) return null;
    const lines = text.split('\n');
    const committed = (head.get(p) ?? '').split('\n');
    const oldest = commits.at(-1);
    const out = [];
    for (let n = a.startLine as number; n <= Math.min(a.endLine as number, lines.length); n++) {
      const line = lines[n - 1] ?? '';
      const c = committed[n - 1] === line ? commits.find((x) => x.texts.has(p)) : undefined;
      // Lines already in the first version keep its commit.
      const from = c && oldest?.texts.get(p)?.split('\n')[n - 1] === line ? oldest : c;
      out.push(
        from
          ? {
              line: n,
              commit: from.commit,
              author: from.author,
              time: from.time,
              summary: from.subject,
              uncommitted: false,
            }
          : {
              line: n,
              commit: NOT_COMMITTED,
              author: 'Not Committed Yet',
              time: nowSec,
              summary: 'Version of the file on disk',
              uncommitted: true,
            },
      );
    }
    return out;
  },
  git_conflict: (a) => {
    checkRepo(a);
    const p = repoPath(a.path as string);
    if (!mockOp?.conflicts.has(p)) return null;
    const blob = (t: string | undefined) => (t === undefined ? null : { text: t });
    return {
      kind: 'bothModified',
      base: blob(mockOp.base.get(p)),
      ours: blob(mockOp.ours.get(p)),
      theirs: blob(mockOp.theirs.get(p)),
      oursName: mockOp.names[0],
      theirsName: mockOp.names[1],
    };
  },
  github_pulls: (a) => {
    const filter = a.filter as string;
    const text = (a.text as string).trim().toLowerCase();
    const pulls = MOCK_PULLS.filter((p) =>
      filter === 'closed'
        ? p.state !== 'open'
        : p.state === 'open' &&
          (filter !== 'mine' || p.author === 'you') &&
          (filter !== 'review' || p.number === 12),
    ).filter((p) => !text || p.title.toLowerCase().includes(text));
    return { total: pulls.length, pulls };
  },
  github_pull: (a) => mockPullDetail(mockPullOf(a.number)),
  github_pull_files: (a) => {
    if (a.number !== 12) return { mergeBase: PR_BASE, head: PR_HEAD, files: [], truncated: false };
    return {
      mergeBase: PR_BASE,
      head: PR_HEAD,
      files: [
        { path: 'app.ts', previous: null, change: 'modified', additions: 1, deletions: 0 },
        { path: 'styles/dark.css', previous: null, change: 'added', additions: 3, deletions: 0 },
        {
          path: 'docs/README.md',
          previous: 'README.md',
          change: 'renamed',
          additions: 0,
          deletions: 0,
        },
        { path: 'logo.png', previous: null, change: 'added', additions: 0, deletions: 0 },
      ],
      truncated: false,
    };
  },
  github_file: (a) => {
    const text = PR_FILES.get(`${a.rev as string}:${a.path as string}`);
    if (text === undefined) return null;
    return { text, size: text?.length ?? 4 };
  },
  github_repo_info: (a) => {
    const r = a.repo as { host: string; owner: string; name: string };
    if (r.owner !== 'you' || r.name !== 'site')
      throw fail('notFound', 'Could not resolve to a Repository');
    return {
      repo: { host: r.host, owner: 'you', name: 'site' },
      url: 'https://github.com/you/site',
      defaultBranch: 'main',
      canPush: (globalThis as { __mockGh?: { canPush?: boolean } }).__mockGh?.canPush ?? true,
      parent: null,
      templates: [
        {
          filename: '.github/pull_request_template.md',
          body: '## What\n\n## Why\n',
        },
      ],
    };
  },
  github_branches: (a) => {
    const text = (a.text as string).trim().toLowerCase();
    const names = ['main', 'feature/dark-mode', 'release/1.0', 'gh-pages'].filter((n) =>
      n.includes(text),
    );
    return { names, total: names.length };
  },
  github_open_pull_of: (a) => {
    const p = MOCK_PULLS.find(
      (x) => x.state === 'open' && x.headOwner === a.headOwner && x.headRef === a.branch,
    );
    return p ? { number: p.number, title: p.title, url: p.url, draft: p.draft } : null;
  },
  github_create_pull: (a) => {
    const n = a.pull as {
      base: string;
      head: string;
      headOwner: string | null;
      title: string;
      body: string;
      draft: boolean;
    };
    const owner = n.headOwner ?? 'you';
    if (MOCK_PULLS.some((x) => x.state === 'open' && x.headOwner === owner && x.headRef === n.head))
      throw fail(
        'invalid',
        `Validation Failed: A pull request already exists for ${owner}:${n.head}.`,
      );
    const number = Math.max(...MOCK_PULLS.map((x) => x.number)) + 1;
    const p = mockPull(number, n.title, {
      author: 'you',
      headRef: n.head,
      baseRef: n.base,
      draft: n.draft,
      createdAt: hoursAgo(0),
      updatedAt: hoursAgo(0),
    });
    MOCK_PULLS.unshift(p);
    createdBodies.set(number, n.body);
    return { number, title: p.title, url: p.url, draft: p.draft };
  },
  github_my_repos: (a) => {
    if (a.host !== 'github.com')
      throw fail('authentication', `gh is not logged in to ${String(a.host)}`);
    const repo = (
      owner: string,
      name: string,
      hours: number,
      more: { description?: string; private?: boolean; fork?: boolean; archived?: boolean } = {},
    ) => ({
      owner,
      name,
      description: more.description ?? null,
      private: more.private ?? false,
      fork: more.fork ?? false,
      archived: more.archived ?? false,
      pushedAt: hoursAgo(hours),
    });
    const repos = [
      repo('you', 'site', 1, { description: 'My personal site' }),
      repo('acme', 'api', 3, { description: 'The Acme API', private: true }),
      repo('you', 'dotfiles', 30, { private: true }),
      repo('you', 'vite', 200, { description: 'Next generation frontend tooling', fork: true }),
      repo('acme', 'legacy', 2000, { archived: true }),
    ];
    return { login: 'you', repos, total: repos.length };
  },
  github_owners: (a) => {
    if (a.host !== 'github.com')
      throw fail('authentication', `gh is not logged in to ${String(a.host)}`);
    return { login: 'you', orgs: ['acme'] };
  },
  github_create_repo: (a) => {
    const r = a.repo as { org: string | null; name: string; description: string; private: boolean };
    const owner = r.org ?? 'you';
    const taken = owner === 'you' && ['site', 'dotfiles', 'vite'].includes(r.name);
    if (taken)
      throw fail('invalid', 'Repository creation failed.: name already exists on this account');
    return { owner, name: r.name, url: `https://github.com/${owner}/${r.name}` };
  },
  github_fork: (a) => {
    const r = a.repo as { host: string; owner: string; name: string };
    const f = a.forkTo as { org: string | null; name: string | null };
    const owner = f.org ?? 'you';
    if (owner === r.owner) throw fail('invalid', 'Cannot fork a repository into its own account');
    const name = f.name ?? r.name;
    return { owner, name, url: `https://github.com/${owner}/${name}` };
  },
  github_comment: (a) => {
    const p = mockPullOf(a.number);
    p.comments += 1;
    p.updatedAt = hoursAgo(0);
    pullActivity(p).events.push({
      kind: 'comment',
      id: `c-new-${String(nextEvent++)}`,
      author: 'you',
      body: a.body as string,
      at: hoursAgo(0),
      url: `${p.url}#issuecomment-${String(nextEvent)}`,
      state: null,
      codeComments: 0,
    });
    return null;
  },
  github_review: (a) => {
    const p = mockPullOf(a.number);
    const event = a.event as 'approve' | 'requestChanges' | 'comment';
    if (p.author === 'you' && event !== 'comment')
      throw fail(
        'invalid',
        event === 'approve'
          ? 'Review Can not approve your own pull request'
          : 'Review Can not request changes on your own pull request',
      );
    if (a.commit !== PR_HEAD)
      throw fail('conflict', 'The pull request has new commits; read it again first');
    const state =
      event === 'approve'
        ? 'approved'
        : event === 'requestChanges'
          ? 'changesRequested'
          : 'commented';
    const act = pullActivity(p);
    act.events.push({
      kind: 'review',
      id: `r-new-${String(nextEvent++)}`,
      author: 'you',
      body: a.body as string,
      at: hoursAgo(0),
      url: `${p.url}#pullrequestreview-${String(nextEvent)}`,
      state,
      codeComments: 0,
    });
    if (state !== 'commented') {
      act.reviewed.set('you', state);
      act.requested = act.requested.filter((l) => l !== 'you');
      p.review = state;
    }
    p.updatedAt = hoursAgo(0);
    return null;
  },
  github_reviewer_candidates: (a) => {
    const text = (a.text as string).trim().toLowerCase();
    return MOCK_PEOPLE.filter(
      (u) => !text || u.login.includes(text) || (u.name ?? '').toLowerCase().includes(text),
    );
  },
  github_request_reviewers: (a) => {
    const p = mockPullOf(a.number);
    const act = pullActivity(p);
    const remove = a.remove as string[];
    act.requested = [
      ...act.requested.filter((l) => !remove.includes(l)),
      ...(a.add as string[]).filter((l) => !act.requested.includes(l)),
    ];
    return null;
  },
  github_merge: (a) => {
    const p = mockPullOf(a.number);
    const m = a.m as { method: string; head: string; title: string | null; message: string | null };
    if (p.state !== 'open') throw fail('invalid', 'Pull Request is not mergeable');
    if (m.head !== PR_HEAD)
      throw fail(
        'conflict',
        'The pull request has new commits since it was shown; read it again before merging',
      );
    p.state = 'merged';
    p.updatedAt = hoursAgo(0);
    pullActivity(p).merged = { at: hoursAgo(0), ...m };
    return { sha: 'e'.repeat(40) };
  },
  github_delete_branch: (a) => {
    deletedBranches.add(a.branch as string);
    return null;
  },
  github_update_branch: (a) => {
    const p = mockPullOf(a.number);
    pullActivity(p).updated = true;
    return null;
  },
  github_set_pull_open: (a) => {
    const p = mockPullOf(a.number);
    if (p.state === 'merged') throw fail('invalid', 'A merged pull request cannot be reopened');
    p.state = a.open ? 'open' : 'closed';
    pullActivity(p).closedAt = a.open ? null : hoursAgo(0);
    p.updatedAt = hoursAgo(0);
    return null;
  },
  github_set_draft: (a) => {
    const p = MOCK_PULLS.find((x) => `PR_${String(x.number)}` === a.node);
    if (!p) throw fail('notFound', 'Could not resolve to a node');
    p.draft = a.draft as boolean;
    p.updatedAt = hoursAgo(0);
    return null;
  },
  // The GitHub CLI, logged in as the owner of the site's origin; tests change that with
  // `window.__mockGh` (`{ installed: false }`, `{ loggedIn: false }`).
  github_status: () => {
    const gh = (globalThis as { __mockGh?: { installed?: boolean; loggedIn?: boolean } }).__mockGh;
    const installed = gh?.installed ?? true;
    return {
      installed,
      version: installed ? '2.89.0' : null,
      tooOld: false,
      accounts:
        installed && (gh?.loggedIn ?? true)
          ? [{ host: 'github.com', login: 'you', active: true, ok: true, protocol: 'https' }]
          : [],
    };
  },
  git_resolve: (a) => {
    checkRepo(a);
    const p = repoPath(a.path as string);
    if (!mockOp?.conflicts.has(p)) throw fail('invalid', `${String(a.path)} has no conflict`);
    const t =
      a.how === 'ours' ? mockOp.ours.get(p) : a.how === 'theirs' ? mockOp.theirs.get(p) : undefined;
    if (t === undefined) {
      localFs.nodes.delete(p);
      staged.delete(p);
    } else {
      writeRepoFile(p, t);
      staged.set(p, t);
    }
    mockOp.conflicts.delete(p);
    return null;
  },
  git_stage: (a) => {
    checkRepo(a);
    for (const rel of a.paths as string[]) {
      const p = repoPath(rel);
      mockOp?.conflicts.delete(p);
      const files = filesAt(p);
      if (files.length === 0) staged.delete(p);
      for (const f of files) staged.set(f, textOf(f) ?? '');
    }
    return null;
  },
  git_unstage: (a) => {
    checkRepo(a);
    for (const rel of a.paths as string[]) {
      const p = repoPath(rel);
      for (const f of [...staged.keys(), ...head.keys()].filter((k) => inside(p, k))) {
        const h = head.get(f);
        if (h === undefined) staged.delete(f);
        else staged.set(f, h);
      }
    }
    return null;
  },
  git_discard: (a) => {
    checkRepo(a);
    for (const rel of a.paths as string[]) {
      const p = repoPath(rel);
      const s = staged.get(p);
      if (s !== undefined) writeRepoFile(p, s);
      else for (const k of subtree(localFs, p)) localFs.nodes.delete(k);
    }
    return null;
  },
  git_commit: (a) => {
    checkRepo(a);
    const message = (a.message as string).trim();
    const amend = a.amend as boolean;
    if (!message && !amend) throw fail('invalid', 'the commit message is empty');
    if (mockOp?.kind === 'merge') {
      if (mockOp.conflicts.size > 0)
        throw fail(
          'internal',
          'git commit: error: Committing is not possible because you have unmerged files.',
        );
      putBack(mockOp.kept);
      mockOp = null;
    } else if (!amend && sameMap(head, staged))
      throw fail('internal', 'git commit: nothing to commit, working tree clean');
    const prev = commits[0];
    const entry: MockCommit = {
      commit: hexHash(`${String(Date.now())}:${message}:${String(mockCommits)}`),
      author: 'You',
      email: 'you@example.com',
      time: Math.floor(Date.now() / 1000),
      subject: (message.split('\n')[0] ?? '') || (prev?.subject ?? ''),
      texts: new Map(staged),
    };
    if (amend) commits.shift();
    commits.unshift(entry);
    mockCommits++;
    const branch = currentBranch();
    if (branch) {
      branch.time = entry.time;
      if (!amend && branch.upstream) branch.ahead = (branch.ahead ?? 0) + 1;
    }
    head.clear();
    for (const [k, v] of staged) head.set(k, v);
    return entry.commit.slice(0, 7);
  },
  git_branches: (a) => {
    checkRepo(a);
    return {
      branches: [...mockBranches]
        .sort((x, y) => y.time - x.time)
        .map((b) => ({
          name: shortRef(b.refname),
          refname: b.refname,
          remote: b.refname.startsWith('refs/remotes/'),
          current: b.refname === currentRef,
          upstream: b.upstream,
          ahead: b.upstream ? (b.ahead ?? 0) : null,
          behind: behindOf(b),
          gone: false,
          time: b.time,
        })),
      truncated: false,
    };
  },
  // A pull request of you/site: `<remote>/pull/<n>` (and its branch `<remote>/<head>`).
  git_fetch_pull: async (a) => {
    checkRepo(a);
    const remote = a.remote as string;
    if (!mockRemotes.some((r) => r.name === remote))
      throw fail('notFound', `there is no remote “${remote}”`);
    await netProgress(a, ['Receiving objects']);
    const n = a.number as number;
    const headRef = a.head as string | null;
    const branch = (name: string) => mockBranches.find((b) => b.refname === name);
    const ownBranch = headRef ? branch(`refs/remotes/${remote}/${headRef}`) : undefined;
    const tree =
      n === 7
        ? withText('deps.txt', () => 'vite 6.0.2\n')
        : (ownBranch?.tree ?? (n === 12 ? darkMode : new Map(head)));
    const put = (refname: string) => {
      const b = branch(refname);
      if (b) b.tree = new Map(tree);
      else mockBranches.push({ refname, upstream: null, ahead: null, time: nowSec, tree });
    };
    put(`refs/remotes/${remote}/pull/${String(n)}`);
    if (headRef) put(`refs/remotes/${remote}/${headRef}`);
    return null;
  },
  git_fast_forward: (a) => {
    checkRepo(a);
    const cur = currentBranch();
    const target = mockBranches.find((b) => b.refname === a.target);
    if (!cur) throw fail('invalid', 'HEAD is detached: switch to a branch first');
    if (!target) throw fail('notFound', `there is no branch “${String(a.target)}”`);
    if (sameMap(cur.tree, target.tree)) return 'upToDate';
    if ((cur.ahead ?? 0) > 0) return 'diverged';
    checkout(target, currentRef);
    cur.tree = new Map(target.tree);
    return 'forwarded';
  },
  git_switch: (a) => {
    checkRepo(a);
    const name = a.branch as string;
    const start = a.start as string | null;
    const track = a.track as boolean;
    if (!/^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)[^\s~^:?*[\\]+(?<![/.])$/.test(name))
      throw fail('invalid', `“${name}” is not a valid branch name`);
    const refname = `refs/heads/${name}`;
    if (start === null) {
      const target = mockBranches.find((b) => b.refname === refname);
      if (!target) throw fail('notFound', `there is no branch “${name}”`);
      if (refname !== currentRef) checkout(target, refname);
      return null;
    }
    if (mockBranches.some((b) => b.refname === refname))
      throw fail('internal', `git switch: fatal: a branch named '${name}' already exists`);
    const from = start === 'HEAD' ? { ...currentBranch(), tree: new Map(head) } : null;
    const at = logCommits(true).find((c) => c.commit === start);
    const base =
      from ??
      mockBranches.find((b) => b.refname === start) ??
      (at ? { time: at.time, tree: at.texts } : undefined);
    if (!base?.tree) throw fail('internal', `git switch: fatal: invalid reference: ${start}`);
    checkout(
      { refname, upstream: null, ahead: null, time: base.time ?? nowSec, tree: new Map(base.tree) },
      refname,
    );
    const created = currentBranch();
    if (created && track) {
      created.upstream = shortRef(start);
      created.ahead = 0;
    }
    return null;
  },
  ...branchHandlers,
  ...stashHandlers,
  ...tagHandlers,
  ...historyHandlers,
};

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** The archive at `path` of `source`, read. */
async function archiveAt(source: Source, path: string) {
  const p = norm(path);
  const node = fileNode(fsOf(source), p);
  if (node.kind === 'dir') throw fail('invalid', `${p} is not a file`);
  return readMockArchive(bytesOf(node, p), p);
}

/** Creates folder `path` and the folders above it; `false` if a file is in the way. */
function mkdirs(fs: MemFs, path: string): boolean {
  const missing: string[] = [];
  for (let d: string | null = path; d; d = parent(d)) {
    const n = fs.nodes.get(d);
    if (n?.kind === 'file') return false;
    if (n) break;
    missing.push(d);
  }
  for (const d of missing.reverse())
    fs.nodes.set(d, { kind: 'dir', size: 0, modified: Date.now(), mode: 0o755 });
  return true;
}

const archiveHandlers: Record<string, Handler> = {
  archive_list: async (a) => {
    const source = a.source as Source;
    const archive = await archiveAt(source, a.path as string);
    return {
      format: archive.format,
      entries: archive.entries.map(({ read: _read, ...e }) => e),
      truncated: false,
      localTimes: archive.localTimes,
      warning: null,
      archiveSize: fileNode(fsOf(source), norm(a.path as string)).size,
    };
  },
  archive_read_entry: async (a) => {
    const archive = await archiveAt(a.source as Source, a.path as string);
    const entry = archive.entries.find((e) => e.path === a.entry && e.kind === 'file');
    if (!entry) throw fail('notFound', `${String(a.entry)} is not a file in this archive`);
    if (entry.encrypted)
      throw fail('unsupported', `${entry.path} is encrypted; encrypted entries are not supported`);
    const bytes = await entry.read();
    const max = (a.maxBytes as number | null) ?? 16 * 1024 * 1024;
    const base = { entry: entry.path, size: bytes.length, encoding: 'utf8', tooLarge: false };
    if (bytes.length > max)
      return { ...base, text: null, data: null, binary: false, tooLarge: true };
    let text: string | null = null;
    if (!a.raw && !bytes.subarray(0, 8192).includes(0)) {
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        text = null;
      }
    }
    return text === null
      ? { ...base, text: null, data: toBase64(bytes), binary: !a.raw }
      : { ...base, text, data: null, binary: false };
  },
  archive_extract: async (a) => {
    const r = a.request as {
      source: Source;
      path: string;
      entries: string[] | null;
      destDir: string;
      overwrite: boolean;
    };
    const progress = a.progress as { onmessage?: (m: unknown) => void } | undefined;
    const fs = fsOf(r.source);
    const archive = await archiveAt(r.source, r.path);
    const dest = norm(r.destDir);
    if (!mkdirs(fs, dest)) throw fail('invalid', `${dest} is not a folder`);
    const takes = (p: string) =>
      !r.entries || r.entries.some((s) => s === '' || p === s || p.startsWith(`${s}/`));
    const report = {
      files: 0,
      dirs: 0,
      bytes: 0,
      existing: [] as string[],
      skipped: [] as { path: string; reason: string }[],
      skippedTotal: 0,
    };
    const skip = (path: string, reason: string) => {
      report.skipped.push({ path, reason });
      report.skippedTotal++;
    };
    const written = new Set<string>();
    for (const e of archive.entries) {
      if (!takes(e.path)) continue;
      if (e.unsafePath) skip(e.path, 'unsafePath');
      else if (e.kind === 'symlink') skip(e.path, 'link');
      else if (e.kind === 'other') skip(e.path, 'special');
      else if (e.encrypted) skip(e.path, 'encrypted');
      else if (e.kind === 'dir') {
        if (mkdirs(fs, join(dest, e.path))) report.dirs++;
        else skip(e.path, 'blocked');
      } else {
        const target = join(dest, e.path);
        const existing = fs.nodes.get(target);
        if (!mkdirs(fs, parent(target) ?? dest) || existing?.kind === 'dir') {
          skip(e.path, 'blocked');
          continue;
        }
        if (existing && !r.overwrite && !written.has(target)) {
          report.existing.push(e.path);
          continue;
        }
        const content = await e.read();
        fs.nodes.set(target, {
          kind: 'file',
          size: content.length,
          modified: e.mtime ?? Date.now(),
          mode: 0o644,
          content,
        });
        written.add(target);
        report.files++;
        report.bytes += content.length;
      }
    }
    progress?.onmessage?.({ files: report.files, bytes: report.bytes });
    return report;
  },
};

// --- Pull requests on GitHub (the site's origin, you/site) ----------------------------------

const PR_BASE = 'b'.repeat(40);
const PR_HEAD = 'c'.repeat(40);
/** Files of the dark-mode pull request, by `<commit>:<path>` (`null`: not text). */
const PR_FILES = new Map<string, string | null>([
  [`${PR_BASE}:app.ts`, "export const name = 'site';\n"],
  [`${PR_HEAD}:app.ts`, "export const name = 'site';\nexport const theme = 'dark';\n"],
  [`${PR_HEAD}:styles/dark.css`, 'body {\n  background: #111;\n}\n'],
  [`${PR_BASE}:README.md`, '# Site\n'],
  [`${PR_HEAD}:docs/README.md`, '# Site\n'],
  [`${PR_HEAD}:logo.png`, null],
]);

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

interface MockPull {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  author: string | null;
  createdAt: string;
  updatedAt: string;
  headRef: string;
  headOwner: string | null;
  headRepo: string | null;
  crossRepository: boolean;
  baseRef: string;
  comments: number;
  review: 'approved' | 'changesRequested' | 'reviewRequired' | null;
  checks: 'success' | 'failure' | 'pending' | null;
  labels: { name: string; color: string }[];
}

function mockPull(
  number: number,
  title: string,
  more: Partial<MockPull> & Pick<MockPull, 'author' | 'headRef'>,
): MockPull {
  return {
    number,
    title,
    url: `https://github.com/you/site/pull/${String(number)}`,
    state: 'open',
    draft: false,
    createdAt: hoursAgo(number * 5),
    updatedAt: hoursAgo(number),
    headOwner: 'you',
    headRepo: 'site',
    crossRepository: false,
    baseRef: 'main',
    comments: 0,
    review: null,
    checks: null,
    labels: [],
    ...more,
  };
}

const MOCK_PULLS: MockPull[] = [
  mockPull(12, 'Add a dark mode', {
    author: 'ana',
    headRef: 'feature/dark-mode',
    comments: 1,
    review: 'approved',
    checks: 'success',
    labels: [{ name: 'enhancement', color: 'a2eeef' }],
  }),
  mockPull(9, 'Fix the footer links', {
    author: 'you',
    headRef: 'fix/footer-links',
    draft: true,
    review: 'reviewRequired',
    checks: 'pending',
  }),
  mockPull(7, 'Bump vite from 6.0.1 to 6.0.2', {
    author: 'dependabot',
    headRef: 'dependabot/npm/vite-6.0.2',
    headOwner: 'dependabot',
    headRepo: 'site',
    crossRepository: true,
    checks: 'failure',
    labels: [{ name: 'dependencies', color: '0366d6' }],
  }),
  mockPull(5, 'Rewrite the header', { author: 'you', headRef: 'header', state: 'merged' }),
  mockPull(3, 'Try a new font', { author: 'bo', headRef: 'font', state: 'closed' }),
];

/** The descriptions of the pull requests opened with `github_create_pull`. */
const createdBodies = new Map<number, string>();

function mockPullOf(number: unknown): MockPull {
  const p = MOCK_PULLS.find((x) => x.number === number);
  if (!p) throw fail('notFound', `Pull request #${String(number)} was not found`);
  return p;
}

/** People who can be asked to review. */
const MOCK_PEOPLE = [
  { login: 'ana', name: 'Ana Lima' },
  { login: 'bo', name: 'Bo Berg' },
  { login: 'cy', name: null },
  { login: 'dee', name: 'Dee Okafor' },
  { login: 'you', name: 'You' },
];

interface MockEvent {
  kind: 'comment' | 'review';
  id: string;
  author: string | null;
  body: string;
  at: string;
  url: string;
  state: 'approved' | 'changesRequested' | 'commented' | null;
  codeComments: number;
}

/** What was done to each pull request in the app: comments, reviews, reviewers, merging. */
interface PullActivity {
  events: MockEvent[];
  /** Who is asked to review (and has not). */
  requested: string[];
  reviewed: Map<string, 'approved' | 'changesRequested'>;
  merged: { at: string; method: string; title: string | null; message: string | null } | null;
  closedAt: string | null;
  /** Its branch was brought up to date. */
  updated: boolean;
}
const activity = new Map<number, PullActivity>();
let nextEvent = 1;
/** Branches deleted on GitHub. */
const deletedBranches = new Set<string>();

function pullActivity(p: MockPull): PullActivity {
  let a = activity.get(p.number);
  if (!a) {
    const dark = p.number === 12;
    a = {
      events: [],
      requested: dark ? ['you'] : [],
      reviewed: new Map(dark ? [['cy', 'approved' as const]] : []),
      merged: null,
      closedAt: null,
      updated: false,
    };
    activity.set(p.number, a);
  }
  return a;
}

function mockPullDetail(p: MockPull) {
  const dark = p.number === 12;
  const act = activity.get(p.number);
  const behind = p.number === 7 && !act?.updated;
  const events = [...baseEvents(p), ...(act?.events ?? [])];
  return {
    pull: p,
    nodeId: `PR_${String(p.number)}`,
    body: createdBodies.has(p.number)
      ? (createdBodies.get(p.number) ?? '')
      : dark
        ? [
            '## What',
            '',
            'Adds a **dark mode** that follows the system, see [the design](https://github.com/you/site/issues/4).',
            '',
            '- [x] Colours',
            '- [ ] Images',
            '',
            '```ts',
            "export const theme = 'dark';",
            '```',
            '',
            '![Screenshot](https://example.com/shot.png)',
            '',
            'More on [the blog](https://example.com/blog).',
          ].join('\n')
        : '',
    additions: dark ? 4 : 1,
    deletions: 0,
    changedFiles: dark ? 4 : 1,
    headOid: PR_HEAD,
    baseOid: PR_BASE,
    mergeable: 'mergeable',
    mergeState: dark ? 'clean' : p.draft ? 'draft' : behind ? 'behind' : 'blocked',
    mergedAt: p.state === 'merged' ? (act?.merged?.at ?? hoursAgo(2)) : null,
    mergedBy: p.state === 'merged' ? 'you' : null,
    closedAt: p.state === 'open' ? null : (act?.merged?.at ?? act?.closedAt ?? hoursAgo(2)),
    maintainerCanModify: false,
    headRefExists: !deletedBranches.has(p.headRef),
    viewerCanUpdate: true,
    viewerDidAuthor: p.author === 'you',
    viewerCanPush: true,
    mergeMethods: ['merge', 'squash', 'rebase'],
    reviewers: reviewersOf(p),
    commits: [
      {
        oid: 'd'.repeat(40),
        headline: dark ? 'Add the dark colours' : p.title,
        author: p.author,
        date: hoursAgo(p.number + 1),
        checks: p.checks,
      },
      ...(dark
        ? [
            {
              oid: PR_HEAD,
              headline: 'Follow the system',
              author: 'ana',
              date: hoursAgo(12),
              checks: 'success',
            },
          ]
        : []),
    ],
    commitCount: dark ? 2 : 1,
    events,
    hiddenEvents: 0,
    checks: dark
      ? [
          {
            name: 'test',
            workflow: 'CI',
            state: 'success',
            url: 'https://github.com/you/site/actions/runs/1',
            description: null,
          },
          {
            name: 'lint',
            workflow: 'CI',
            state: 'success',
            url: 'https://github.com/you/site/actions/runs/1',
            description: null,
          },
          {
            name: 'preview',
            workflow: null,
            state: 'skipped',
            url: null,
            description: 'Not needed',
          },
        ]
      : [],
  };
}

/** Who reviewed the pull request or is asked to. */
function reviewersOf(p: MockPull) {
  const act = activity.get(p.number) ?? pullActivity(p);
  return [
    ...[...act.reviewed].map(([login, state]) => ({ login, team: false, state })),
    ...act.requested
      .filter((l) => !act.reviewed.has(l))
      .map((login) => ({ login, team: false, state: null })),
  ];
}

/** The conversation each pull request starts with. */
function baseEvents(p: MockPull): MockEvent[] {
  const dark = p.number === 12;
  return dark
    ? [
        {
          kind: 'comment',
          id: 'c1',
          author: 'bo',
          body: 'Looks great! Does it follow the system setting?',
          at: hoursAgo(11),
          url: `${p.url}#issuecomment-1`,
          state: null,
          codeComments: 0,
        },
        {
          kind: 'review',
          id: 'r1',
          author: 'cy',
          body: '',
          at: hoursAgo(10),
          url: `${p.url}#pullrequestreview-1`,
          state: 'commented',
          codeComments: 2,
        },
        {
          kind: 'review',
          id: 'r2',
          author: 'cy',
          body: 'Ship it :rocket:',
          at: hoursAgo(9),
          url: `${p.url}#pullrequestreview-2`,
          state: 'approved',
          codeComments: 0,
        },
      ]
    : [];
}

export const editorFsHandlers: Record<string, Handler> = {
  ...gitHandlers,
  ...archiveHandlers,
  fs_stat: (a) => {
    const p = norm(a.path as string);
    return entryOf(p, fileNode(fsOf(a.source as Source), p));
  },
  fs_resolve: (a) => {
    const fs = fsOf(a.source as Source);
    const raw = a.path as string;
    const given = a.base as string | null;
    const baseDir = given === null || given === '' ? fs.home : given;
    const abs = raw === '~' ? fs.home : raw.startsWith('~/') ? join(fs.home, raw.slice(2)) : raw;
    const p = norm(abs.startsWith('/') ? abs : `${baseDir}/${abs}`);
    const node = fs.nodes.get(p);
    return node ? entryOf(p, node) : null;
  },
  fs_read_text: (a) => {
    const p = norm(a.path as string);
    const node = fileNode(fsOf(a.source as Source), p);
    if (node.kind === 'dir') throw fail('invalid', `${p} is a folder`);
    const meta = {
      path: a.path as string,
      encoding: 'utf8',
      size: node.size,
      modified: node.modified,
      version: versionOf(node),
    };
    const max = (a.maxBytes as number | null) ?? 64 * 1024 * 1024;
    if (node.size > max) return { ...meta, text: null, binary: false, tooLarge: true };
    const bytes = bytesOf(node, p);
    let text: string | null = null;
    if (!bytes.subarray(0, 8192).includes(0)) {
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        text = null;
      }
    }
    return { ...meta, text, binary: text === null, tooLarge: false };
  },
  // The lines asked for of files on this device (previews of usages).
  fs_read_lines: (a) =>
    (a.requests as { path: string; lines: number[] }[]).map(({ path, lines }) => {
      try {
        const p = norm(path);
        const node = fileNode(fsOf({ type: 'local' }), p);
        if (node.kind === 'dir') throw fail('invalid', `${p} is not a file`);
        const all = new TextDecoder('utf-8')
          .decode(bytesOf(node, p))
          .replace(/^\uFEFF/, '')
          .split('\n')
          .map((l) => l.replace(/\r$/, ''));
        return { path, lines: lines.map((n) => all[n] ?? null), error: null };
      } catch (e) {
        return { path, lines: [], error: (e as { message?: string }).message ?? String(e) };
      }
    }),
  fs_stage_text: (a) => {
    const id = (a.stage as string | null) ?? `stage-${String(nextStage++)}`;
    stages.set(id, (stages.get(id) ?? '') + (a.text as string));
    return id;
  },
  fs_write_text: (a) => {
    const r = a.request as {
      source: Source;
      path: string;
      text: string;
      encoding: string;
      mode: { type: 'new' } | { type: 'unchanged'; version: string } | { type: 'overwrite' };
      staged: string | null;
    };
    const fs = fsOf(r.source);
    const p = norm(r.path);
    const existing = fs.nodes.get(p);
    if (existing?.kind === 'dir') throw fail('unsupported', `${p} is not a regular file`);
    if (r.mode.type === 'new' && existing) throw fail('conflict', `already exists: ${p}`);
    if (r.mode.type === 'unchanged' && (!existing || versionOf(existing) !== r.mode.version))
      throw fail('conflict', `${p} was changed by another program since it was opened`);
    statDir(fs, parent(p) ?? '/');
    // Containers run as root: their system files can be written.
    if (r.source.type !== 'container' && readOnlyForUser(p))
      throw fail('invalid', `permission denied: ${p}`);
    let text = r.text;
    if (r.staged) {
      text = (stages.get(r.staged) ?? '') + text;
      stages.delete(r.staged);
    }
    // `base64`: binary content (an edited image).
    const content = r.encoding === 'base64' ? fromBase64(text) : encoder.encode(text);
    const node: Node = {
      kind: 'file',
      size: content.length,
      // Strictly increasing, like a real file system's clock after a write.
      modified: Math.max(Date.now(), (existing?.modified ?? 0) + 1),
      mode: existing?.mode ?? 0o644,
      content,
    };
    fs.nodes.set(p, node);
    return { size: node.size, modified: node.modified, version: versionOf(node) };
  },
  media_token: (a) => {
    const p = norm(a.path as string);
    const node = fileNode(fsOf(a.source as Source), p);
    const k = `${JSON.stringify(a.source)}:${p}:${versionOf(node)}`;
    let url = mediaUrls.get(k);
    if (!url) {
      const ext = p.split('.').pop()?.toLowerCase() ?? '';
      const blob = new Blob([bytesOf(node, p).slice()], {
        type: MIME[ext] ?? 'application/octet-stream',
      });
      url = URL.createObjectURL(blob);
      mediaUrls.set(k, url);
    }
    return url;
  },
  fs_find: (a) => {
    const fs = fsOf(a.source as Source);
    const root = norm(a.root as string);
    const files = subtree(fs, root)
      .filter((p) => fs.nodes.get(p)?.kind === 'file')
      .map((p) => p.slice(root === '/' ? 1 : root.length + 1))
      .sort();
    return { files, truncated: false };
  },
  fs_search: (a) => {
    const q = a.query as {
      source: Source;
      root: string;
      pattern: string;
      regex: boolean;
      caseSensitive: boolean;
      wholeWord: boolean;
    };
    const channel = a.channel as { onmessage: (m: unknown) => void };
    const fs = fsOf(q.source);
    const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let src = q.regex ? q.pattern : esc(q.pattern);
    if (q.wholeWord) src = `\\b(?:${src})\\b`;
    let re: RegExp;
    try {
      re = new RegExp(src, q.caseSensitive ? 'g' : 'gi');
    } catch (e) {
      throw fail('invalid', (e as Error).message);
    }
    const matches: unknown[] = [];
    let files = 0;
    for (const p of subtree(fs, norm(q.root))) {
      const node = fs.nodes.get(p);
      if (node?.kind !== 'file' || !node.content) continue;
      files++;
      const text = new TextDecoder().decode(node.content);
      text.split('\n').forEach((line, i) => {
        for (const m of line.matchAll(re)) {
          if (!m[0]) continue;
          matches.push({
            path: p,
            line: i + 1,
            column: m.index + 1,
            length: m[0].length,
            preview: line,
            previewStart: m.index,
          });
        }
      });
    }
    window.setTimeout(() => {
      if (matches.length > 0) channel.onmessage({ type: 'matches', matches });
      channel.onmessage({
        type: 'done',
        files,
        matches: matches.length,
        truncated: false,
        cancelled: false,
        error: null,
      });
    }, 50);
    return null;
  },
  fs_search_cancel: () => null,
  lsp_start: () => {
    throw fail('unsupported', 'language servers need the desktop app');
  },
  lsp_send: () => null,
  lsp_stop: () => null,
  fs_read_range: (a) => {
    const p = norm(a.path as string);
    const bytes = bytesOf(fileNode(fsOf(a.source as Source), p), p);
    const start = a.offset as number;
    return toBase64(bytes.subarray(start, start + Math.min(a.length as number, 1024 * 1024)));
  },
};

/**
 * What `ls` shows in the mock shell: the names in `dir` (folders marked), with dotfiles if `all`
 * (`ls -a`), or `null`.
 */
export function mockList(
  source: Source,
  dir: string,
  all = false,
): { name: string; dir: boolean }[] | null {
  const fs = fsOf(source);
  const p = norm(dir);
  if (fs.nodes.get(p)?.kind !== 'dir') return null;
  return children(fs, p)
    .map((c) => ({ name: base(c), dir: fs.nodes.get(c)?.kind === 'dir' }))
    .filter((e) => all || !e.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Whether `path` exists in the mock file system of `source`. */
export function mockExists(source: Source, path: string): boolean {
  return fsOf(source).nodes.has(norm(path));
}

/**
 * The local files under `dir` whose names end in `suffix`, with their text (the mock language
 * server reads the files of its project that are not open).
 */
export function mockTextFiles(dir: string, suffix: string): { path: string; text: string }[] {
  const d = norm(dir);
  const found: { path: string; text: string }[] = [];
  for (const [p, n] of localFs.nodes) {
    if (n.kind !== 'file' || !p.endsWith(suffix) || !inside(d, p)) continue;
    found.push({ path: p, text: decoder.decode(bytesOf(n, p)) });
  }
  return found;
}

/** Whether `dir` is a folder of the mock file system of `source`. */
export function mockIsDir(source: Source, dir: string): boolean {
  return fsOf(source).nodes.get(norm(dir))?.kind === 'dir';
}

/** The folders the UI watches on this device, by owner (`fs_watch`), as it named them. */
const watched = new Map<string, string[]>();

/**
 * Tells the UI, as the core's watcher does, that the entries of the folder `path` is in
 * changed (when another program, such as the shell, changed them).
 */
function changedOnDisk(source: Source, path: string): void {
  if (source.type !== 'local') return;
  const dir = parent(norm(path));
  const named = [...watched.values()].flat().filter((d) => norm(d) === dir);
  if (named.length > 0) setTimeout(() => void emit('fs://changed', [...new Set(named)]), 150);
}

/** Creates the missing folders of `dir` (`mkdir -p`), each told as the system's watcher would. */
function makeDirs(source: Source, dir: string | null, mode: number): void {
  const fs = fsOf(source);
  const missing: string[] = [];
  for (let d = dir; d && !fs.nodes.has(d); d = parent(d)) missing.unshift(d);
  for (const d of missing) {
    fs.nodes.set(d, { kind: 'dir', size: 0, modified: Date.now(), mode });
    changedOnDisk(source, d);
  }
}

/**
 * `mkdir` (`-p`: with the folders above, and no error if it exists). Resolves an error message
 * as mkdir prints it, or `null`.
 */
export function mockMakeDir(source: Source, path: string, parents: boolean): string | null {
  const fs = fsOf(source);
  const p = norm(path);
  if (fs.nodes.has(p)) return parents && mockIsDir(source, p) ? null : 'File exists';
  const up = parent(p);
  if (!parents && up && !fs.nodes.has(up)) return 'No such file or directory';
  makeDirs(source, p, 0o755);
  return null;
}

/** Creates an empty file at `path` (and its folders), as `mktemp` would. */
export function mockCreateFile(source: Source, path: string): void {
  const fs = fsOf(source);
  const p = norm(path);
  makeDirs(source, parent(p), 0o1777);
  fs.nodes.set(p, {
    kind: 'file',
    size: 0,
    modified: Date.now(),
    mode: 0o600,
    content: new Uint8Array(),
  });
  changedOnDisk(source, p);
}

/** `sudo tee -- to < from`: copies a file's content over another (as root, in the mock shell). */
export function mockCopyContent(source: Source, from: string, to: string): boolean {
  const fs = fsOf(source);
  const src = fs.nodes.get(norm(from));
  if (src?.kind !== 'file') return false;
  const dst = fs.nodes.get(norm(to));
  const content = bytesOf(src, norm(from)).slice();
  if (dst?.kind === 'file') {
    dst.content = content;
    dst.size = content.length;
    dst.modified = Math.max(Date.now(), dst.modified + 1000);
  } else if (!dst) {
    fs.nodes.set(norm(to), {
      kind: 'file',
      size: content.length,
      modified: Date.now(),
      mode: 0o644,
      content,
    });
    changedOnDisk(source, to);
  } else return false;
  return true;
}

/** `rm -rf`: removes a path and everything under it. */
export function mockRemoveTree(source: Source, path: string): void {
  const fs = fsOf(source);
  const p = norm(path);
  for (const k of [...fs.nodes.keys()]) if (k === p || k.startsWith(`${p}/`)) fs.nodes.delete(k);
  changedOnDisk(source, p);
}

/** Changes a mock file as another program would (for conflict tests). */
function mockTouch(source: Source, path: string, text: string): void {
  const node = fileNode(fsOf(source), path);
  node.content = encoder.encode(text);
  node.size = node.content.length;
  node.modified += 1000;
}

export const fsHandlers: Record<string, Handler> = {
  ...editorFsHandlers,
  fs_watch: (a) => {
    const dirs = a.dirs as string[];
    if (dirs.length > 0) watched.set(a.owner as string, dirs);
    else watched.delete(a.owner as string);
    return null;
  },
  fs_watch_reset: () => {
    watched.clear();
    return null;
  },
  fs_list: (a) => {
    const fs = fsOf(a.source as Source);
    const raw = a.path as string | null;
    const path = statDir(fs, raw === null || raw === '' ? fs.home : raw);
    const entries = children(fs, path).flatMap((p) => {
      const n = fs.nodes.get(p);
      return n ? [entryOf(p, n)] : [];
    });
    return { path, entries };
  },
  fs_mkdir: (a) => {
    const fs = fsOf(a.source as Source);
    const p = norm(a.path as string);
    if (fs.nodes.has(p)) throw fail('internal', `already exists: ${p}`);
    statDir(fs, parent(p) ?? '/');
    fs.nodes.set(p, { kind: 'dir', size: 0, modified: Date.now(), mode: 0o755 });
    return null;
  },
  fs_rename: (a) => {
    const fs = fsOf(a.source as Source);
    const from = norm(a.from as string);
    const to = norm(a.to as string);
    if (fs.nodes.has(to)) throw fail('internal', `already exists: ${to}`);
    if (inside(from, to)) throw fail('invalid', 'a folder cannot be moved into itself');
    statDir(fs, parent(to) ?? '/');
    relocate(fs, from, to);
    return null;
  },
  fs_move: (a) =>
    moveInto(
      fsOf(a.source as Source),
      a.paths as string[],
      a.toDir as string,
      a.conflict as string,
    ),
  fs_remove: (a) => {
    const fs = fsOf(a.source as Source);
    const p = norm(a.path as string);
    const node = fs.nodes.get(p);
    if (!node) throw fail('internal', `not found: ${p}`);
    const all = subtree(fs, p);
    if (node.kind === 'dir' && all.length > 1 && !a.recursive)
      throw fail('internal', `directory not empty: ${p}`);
    for (const k of all) fs.nodes.delete(k);
    return null;
  },
  fs_chmod: (a) => {
    const node = fsOf(a.source as Source).nodes.get(norm(a.path as string));
    if (node) node.mode = a.mode as number;
    return null;
  },
  fs_edit: () => null,
  fs_upload_edit: () => null,
  fs_download: (a) =>
    startTransfer(
      a.source as Source,
      a.path as string,
      { type: 'local' },
      join(localFs.home, 'Downloads'),
      'keepBoth',
    ),
  transfer_start: (a) =>
    (a.paths as string[]).map((p) =>
      startTransfer(a.from as Source, p, a.to as Source, a.toDir as string, a.conflict as string),
    ),
  transfer_list: () => transfers.map((t) => ({ ...t })),
  transfer_cancel: (a) => {
    const t = transfers.find((x) => x.id === a.id);
    if (t && (t.state === 'queued' || t.state === 'running')) {
      for (const h of timers.get(t.id) ?? []) window.clearTimeout(h);
      t.state = 'cancelled';
      transfersChanged();
    }
    return null;
  },
  transfer_clear_finished: () => {
    const keep = transfers.filter((t) => ['queued', 'running', 'paused'].includes(t.state));
    transfers.splice(0, transfers.length, ...keep);
    transfersChanged();
    return null;
  },
};

/** Simulates files dragged from the OS and dropped at a viewport point (CSS pixels). */
async function mockOsDrop(paths: string[], x: number, y: number): Promise<void> {
  const position = { x: x * window.devicePixelRatio, y: y * window.devicePixelRatio };
  await emit('tauri://drag-enter', { paths, position });
  await emit('tauri://drag-over', { position });
  await emit('tauri://drag-drop', { paths, position });
}

/** The roots of the repositories the app watches, sorted. */
function mockGitWatched(): string[] {
  return [...new Set([...gitWatched.values()].flat())].sort();
}

/** Queues a copy of `path` into `toDir` without this window asking for it. */
function mockTransferElsewhere(from: Source, path: string, to: Source, toDir: string): string {
  return startTransfer(from, path, to, toDir, 'keepBoth');
}

/**
 * Commits the changed tracked files of the repository as `git commit -am` in a terminal would,
 * and tells the app when it watches the repository; `true` when it did.
 */
async function mockGitCommitOutside(message: string): Promise<boolean> {
  for (const p of head.keys()) {
    const text = textOf(p);
    if (text === null) staged.delete(p);
    else staged.set(p, text);
  }
  gitHandlers.git_commit?.({ source: { type: 'local' }, root: REPO, message, amend: false });
  if (!mockGitWatched().includes(REPO)) return false;
  await emit('git://changed', { root: REPO, refs: true });
  return true;
}

export function installMockFs(): void {
  const w = window as unknown as {
    __mockOsDrop: typeof mockOsDrop;
    __mockTouch: typeof mockTouch;
    __mockMakeDir: typeof mockMakeDir;
    __mockGitWatched: typeof mockGitWatched;
    __mockGitCommitOutside: typeof mockGitCommitOutside;
    __mockTransferElsewhere: typeof mockTransferElsewhere;
  };
  w.__mockOsDrop = mockOsDrop;
  w.__mockTouch = mockTouch;
  w.__mockMakeDir = mockMakeDir;
  w.__mockGitWatched = mockGitWatched;
  w.__mockGitCommitOutside = mockGitCommitOutside;
  w.__mockTransferElsewhere = mockTransferElsewhere;
}
