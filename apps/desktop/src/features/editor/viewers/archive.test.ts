// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { ArchiveEntry } from '@/lib/ipc';

import {
  allFolders,
  buildTree,
  entryTime,
  extractFolderName,
  selectionPaths,
  summarize,
  visibleRows,
  type ArchiveSort,
} from './archive';

function file(path: string, size: number, packed: number | null = null, mtime = 0): ArchiveEntry {
  return {
    path,
    size,
    compressedSize: packed,
    mtime,
    kind: 'file',
    encrypted: false,
    linkTarget: null,
    unsafePath: false,
  };
}

function dir(path: string): ArchiveEntry {
  return { ...file(path, 0), kind: 'dir' };
}

const ENTRIES = [
  dir('src'),
  file('src/main.rs', 300, 100, 2000),
  file('src/util/strings.rs', 50, 20, 1000),
  file('README.md', 1200, 600, 3000),
  file('assets/logo.png', 9000, 8800, 500),
];

const BY_NAME: ArchiveSort = { key: 'name', asc: true };

describe('archive tree', () => {
  it('builds folders, including the ones the archive only implies', () => {
    const root = buildTree(ENTRIES, false);
    expect(root.children.map((c) => c.name).sort()).toEqual(['README.md', 'assets', 'src']);
    const src = root.children.find((c) => c.name === 'src');
    expect(src?.entry?.path).toBe('src');
    expect(src?.size).toBe(350);
    expect(src?.compressedSize).toBe(120);
    expect(src?.files).toBe(2);
    const assets = root.children.find((c) => c.name === 'assets');
    expect(assets?.entry).toBeNull();
    expect(root.files).toBe(4);
    expect(allFolders(root).sort()).toEqual(['assets', 'src', 'src/util']);
  });

  it('keeps names that try to leave the archive whole, at the top', () => {
    const root = buildTree([{ ...file('../../etc/passwd', 5), unsafePath: true }], false);
    expect(root.children.map((c) => [c.name, c.kind])).toEqual([['../../etc/passwd', 'file']]);
  });

  it('shows the children of open folders, folders first', () => {
    const root = buildTree(ENTRIES, false);
    const closed = visibleRows(root, new Set(), BY_NAME, '');
    expect(closed.map((r) => r.node.path)).toEqual(['assets', 'src', 'README.md']);
    const open = visibleRows(root, new Set(['src']), BY_NAME, '');
    expect(open.map((r) => [r.node.path, r.depth])).toEqual([
      ['assets', 0],
      ['src', 0],
      ['src/util', 1],
      ['src/main.rs', 1],
      ['README.md', 0],
    ]);
  });

  it('sorts by size and date, both ways', () => {
    const root = buildTree(ENTRIES, false);
    const bySize = visibleRows(root, new Set(['src']), { key: 'size', asc: false }, '');
    expect(bySize.map((r) => r.node.path)).toEqual([
      'assets',
      'src',
      'src/util',
      'src/main.rs',
      'README.md',
    ]);
    const files = buildTree([file('a', 1, null, 30), file('b', 1, null, 10)], false);
    const byDate = visibleRows(files, new Set(), { key: 'modified', asc: true }, '');
    expect(byDate.map((r) => r.node.name)).toEqual(['b', 'a']);
  });

  it('filters by path and opens the folders on the way', () => {
    const root = buildTree(ENTRIES, false);
    const rows = visibleRows(root, new Set(), BY_NAME, 'STRINGS');
    expect(rows.map((r) => r.node.path)).toEqual(['src', 'src/util', 'src/util/strings.rs']);
    // A matching folder shows everything in it.
    const inSrc = visibleRows(root, new Set(), BY_NAME, 'src');
    expect(inSrc.map((r) => r.node.path)).toEqual([
      'src',
      'src/util',
      'src/util/strings.rs',
      'src/main.rs',
    ]);
    expect(visibleRows(root, new Set(), BY_NAME, 'nothing')).toEqual([]);
  });

  it('summarizes files and sizes', () => {
    expect(summarize(ENTRIES)).toEqual({
      files: 4,
      folders: 1,
      size: 10_550,
      compressedSize: 9_520,
    });
    expect(summarize([file('x', 5)]).compressedSize).toBeNull();
  });

  it('extracts a selected folder once, with what is in it', () => {
    expect(selectionPaths(['src/main.rs', 'src', 'README.md', 'srcx'])).toEqual([
      'README.md',
      'src',
      'srcx',
    ]);
  });

  it('reads zip times as local wall-clock times', () => {
    const utc = Date.UTC(2024, 1, 29, 12, 30, 15);
    expect(entryTime(utc, false)).toBe(utc);
    const local = entryTime(utc, true);
    const d = new Date(local ?? 0);
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]).toEqual([
      2024, 1, 29, 12, 30,
    ]);
    expect(entryTime(null, true)).toBeNull();
  });

  it('names the folder to extract into after the archive', () => {
    expect(extractFolderName('/a/site.tar.gz')).toBe('site');
    expect(extractFolderName('lib.jar')).toBe('lib');
    expect(extractFolderName('noext')).toBe('noext-files');
  });
});
