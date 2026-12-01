// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * In-memory file systems for the browser mock: one for "this device" and one per host, with
 * listing, mkdir, rename, move, delete, chmod and a transfer queue that copies between them.
 * `window.__mockOsDrop(paths, x, y)` simulates files dropped from the OS at a viewport point.
 */
import { emit } from '@tauri-apps/api/event';

type Handler = (args: Record<string, unknown>) => unknown;
type Kind = 'file' | 'dir';

interface Node {
  kind: Kind;
  size: number;
  modified: number;
  mode: number;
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
  fromHost: string | null;
  toHost: string | null;
}

type Source =
  { type: 'local' } | { type: 'remote'; hostId: string } | { type: 'session'; sessionId: string };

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

const localFs = build('/home/you', {
  Documents: null,
  'Documents/notes.md': 2_310,
  'Documents/budget.xlsx': 48_120,
  Downloads: null,
  Projects: null,
  'Projects/site': null,
  'Projects/site/index.html': 5_400,
  'Projects/site/style.css': 1_980,
  '.bashrc': 3_771,
  'deploy.sh': 812,
  'photo.jpg': 1_482_000,
  'report.pdf': 220_000,
});

const remotes = new Map<string, MemFs>();

function remoteFs(): MemFs {
  return build('/home/deploy', {
    app: null,
    'app/config.yml': 1_204,
    'app/server.js': 18_900,
    logs: null,
    'logs/access.log': 3_400_000,
    'logs/error.log': 92_000,
    releases: null,
    backups: null,
    '.profile': 807,
    'docker-compose.yml': 2_150,
    'README.md': 4_096,
  });
}

function fsOf(source: Source): MemFs {
  if (source.type === 'local') return localFs;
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
    fromHost: from.type === 'remote' ? from.hostId : null,
    toHost: to.type === 'remote' ? to.hostId : null,
  };
  transfers.push(t);
  const steps = [
    window.setTimeout(() => {
      t.state = 'running';
      t.done = Math.round(total / 2);
      t.rate = Math.max(1, total);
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

export const fsHandlers: Record<string, Handler> = {
  fs_list: (a) => {
    const fs = fsOf(a.source as Source);
    const raw = a.path as string | null;
    const path = statDir(fs, raw === null || raw === '' ? fs.home : raw);
    const entries = children(fs, path).flatMap((p) => {
      const n = fs.nodes.get(p);
      if (!n) return [];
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
    }
    return null;
  },
  transfer_clear_finished: () => {
    const keep = transfers.filter((t) => ['queued', 'running', 'paused'].includes(t.state));
    transfers.splice(0, transfers.length, ...keep);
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

export function installMockFs(): void {
  (window as unknown as { __mockOsDrop: typeof mockOsDrop }).__mockOsDrop = mockOsDrop;
}
