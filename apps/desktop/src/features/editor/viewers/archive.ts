// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The archive viewer's model: the flat entry list of an archive as a folder tree (folders the
 * archive only implies are added), sorted, filtered and flattened into the rows on screen, a
 * summary, and the entries a selection extracts.
 */
import type { ArchiveEntry, ArchiveEntryKind } from '@/lib/ipc';

export interface ArchiveNode {
  name: string;
  /** Path inside the archive (`/`-separated); `''` for the root. */
  path: string;
  kind: ArchiveEntryKind;
  /** Bytes unpacked; for folders, of everything below. */
  size: number;
  /** Bytes packed (zip); for folders, of everything below; `null` if the format has none. */
  compressedSize: number | null;
  /** Milliseconds since the epoch. */
  mtime: number | null;
  /** The archive's own entry; `null` for folders it only implies. */
  entry: ArchiveEntry | null;
  children: ArchiveNode[];
  /** Files below a folder. */
  files: number;
}

export type SortKey = 'name' | 'size' | 'compressed' | 'modified';

export interface ArchiveSort {
  key: SortKey;
  asc: boolean;
}

export interface ArchiveRow {
  node: ArchiveNode;
  depth: number;
}

/**
 * Zip stores local wall-clock times; the core sends them as if they were UTC. This reads them
 * as this computer's local time again (what zip tools show).
 */
export function entryTime(mtime: number | null, localTimes: boolean): number | null {
  if (mtime === null || !Number.isFinite(mtime)) return null;
  if (!localTimes) return mtime;
  const d = new Date(mtime);
  return new Date(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate(),
    d.getUTCHours(),
    d.getUTCMinutes(),
    d.getUTCSeconds(),
  ).getTime();
}

function folder(name: string, path: string): ArchiveNode {
  return {
    name,
    path,
    kind: 'dir',
    size: 0,
    compressedSize: null,
    mtime: null,
    entry: null,
    children: [],
    files: 0,
  };
}

/** Totals of the folders, from the bottom up. */
function total(node: ArchiveNode): void {
  if (node.kind !== 'dir') return;
  let size = 0;
  let packed: number | null = null;
  let files = 0;
  for (const c of node.children) {
    total(c);
    size += c.size;
    if (c.compressedSize !== null) packed = (packed ?? 0) + c.compressedSize;
    files += c.kind === 'dir' ? c.files : 1;
  }
  node.size = size;
  node.compressedSize = packed;
  node.files = files;
}

/** The entries as a tree below a root folder (a later entry of the same name wins). */
export function buildTree(entries: ArchiveEntry[], localTimes: boolean): ArchiveNode {
  const root = folder('', '');
  const dirs = new Map<string, ArchiveNode>([['', root]]);
  const dirOf = (path: string): ArchiveNode => {
    const known = dirs.get(path);
    if (known) return known;
    const cut = path.lastIndexOf('/');
    const parent = dirOf(cut < 0 ? '' : path.slice(0, cut));
    const node = folder(path.slice(cut + 1), path);
    // A file of the same name gives way to the folder.
    parent.children = parent.children.filter((c) => c.name !== node.name);
    parent.children.push(node);
    dirs.set(path, node);
    return node;
  };
  for (const e of entries) {
    if (!e.path) continue;
    const time = entryTime(e.mtime, localTimes);
    if (e.kind === 'dir' && !e.unsafePath) {
      const d = dirOf(e.path);
      d.entry = e;
      d.mtime = time;
      continue;
    }
    // Names that try to leave the archive (`../x`, `/etc/x`) stay whole, at the top.
    const cut = e.unsafePath ? -1 : e.path.lastIndexOf('/');
    const parent = dirOf(cut < 0 ? '' : e.path.slice(0, cut));
    const name = e.path.slice(cut + 1);
    if (dirs.has(e.path)) continue;
    parent.children = parent.children.filter((c) => c.name !== name);
    parent.children.push({
      name,
      path: e.path,
      kind: e.kind,
      size: e.kind === 'file' ? (e.size ?? 0) : 0,
      compressedSize: e.compressedSize,
      mtime: time,
      entry: e,
      children: [],
      files: 0,
    });
  }
  total(root);
  return root;
}

function compareNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

/** Folders first, then by `sort` (names break ties). */
export function compareNodes(a: ArchiveNode, b: ArchiveNode, sort: ArchiveSort): number {
  const dirs = Number(b.kind === 'dir') - Number(a.kind === 'dir');
  if (dirs !== 0) return dirs;
  let d = 0;
  if (sort.key === 'size') d = a.size - b.size;
  else if (sort.key === 'compressed') d = (a.compressedSize ?? -1) - (b.compressedSize ?? -1);
  else if (sort.key === 'modified') d = (a.mtime ?? -Infinity) - (b.mtime ?? -Infinity);
  if (d === 0 || Number.isNaN(d)) d = compareNames(a.name, b.name);
  return sort.asc ? d : -d;
}

/** Whether `node` or something below it matches `filter` (lower case). */
function matches(node: ArchiveNode, filter: string, memo: Map<ArchiveNode, boolean>): boolean {
  const known = memo.get(node);
  if (known !== undefined) return known;
  const hit =
    node.path.toLowerCase().includes(filter) || node.children.some((c) => matches(c, filter, memo));
  memo.set(node, hit);
  return hit;
}

/**
 * The rows on screen: the children of open folders, sorted. With a filter, the entries whose
 * path contains it and the folders on the way to them (all open).
 */
export function visibleRows(
  root: ArchiveNode,
  expanded: ReadonlySet<string>,
  sort: ArchiveSort,
  filter: string,
): ArchiveRow[] {
  const f = filter.trim().toLowerCase();
  const memo = new Map<ArchiveNode, boolean>();
  const rows: ArchiveRow[] = [];
  const walk = (node: ArchiveNode, depth: number) => {
    const kids = f ? node.children.filter((c) => matches(c, f, memo)) : node.children;
    for (const c of [...kids].sort((a, b) => compareNodes(a, b, sort))) {
      rows.push({ node: c, depth });
      // Paths hold their folders' names: a folder that matches shows all it holds.
      if (c.kind === 'dir' && (f !== '' || expanded.has(c.path))) walk(c, depth + 1);
    }
  };
  walk(root, 0);
  return rows;
}

/** Every folder path of the tree (expand all). */
export function allFolders(root: ArchiveNode): string[] {
  const out: string[] = [];
  const walk = (n: ArchiveNode) => {
    for (const c of n.children)
      if (c.kind === 'dir') {
        out.push(c.path);
        walk(c);
      }
  };
  walk(root);
  return out;
}

export interface ArchiveSummary {
  files: number;
  folders: number;
  size: number;
  compressedSize: number | null;
}

export function summarize(entries: ArchiveEntry[]): ArchiveSummary {
  let files = 0;
  let folders = 0;
  let size = 0;
  let packed: number | null = null;
  for (const e of entries) {
    if (e.kind === 'dir') folders++;
    else if (e.kind === 'file') {
      files++;
      size += e.size ?? 0;
      if (e.compressedSize !== null) packed = (packed ?? 0) + e.compressedSize;
    }
  }
  return { files, folders, size, compressedSize: packed };
}

/** The paths to extract for a selection: a selected folder covers what is below it. */
export function selectionPaths(selected: Iterable<string>): string[] {
  const all = [...new Set(selected)].filter(Boolean).sort();
  const out: string[] = [];
  for (const p of all) if (!out.some((d) => p.startsWith(`${d}/`))) out.push(p);
  return out;
}

/** A folder name for extracting `archive` into: its name without the archive extension. */
export function extractFolderName(archive: string): string {
  const base = archive.split(/[\\/]/).filter(Boolean).pop() ?? archive;
  const stem = base.replace(/\.(tar\.gz|tar\.bz2|tar\.xz|tgz|tar|gz|[a-z0-9]+)$/i, '');
  return stem && stem !== base ? stem : `${base}-files`;
}
