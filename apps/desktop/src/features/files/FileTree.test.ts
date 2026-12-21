// SPDX-License-Identifier: GPL-3.0-or-later
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FileEntry } from '@/lib/ipc';

import {
  clearExpanded,
  collapseAll,
  expandedOf,
  pruneExpanded,
  sortEntries,
  widestRow,
} from './FileTree';

const entry = (name: string, kind: FileEntry['kind'] = 'file'): FileEntry =>
  ({ name, kind, path: `/r/${name}`, hidden: false }) as FileEntry;

describe('sortEntries', () => {
  it('puts folders first, then names in natural order', () => {
    const list = [entry('b10'), entry('B2'), entry('z', 'dir'), entry('a1')];
    expect(sortEntries(list).map((e) => e.name)).toEqual(['z', 'a1', 'B2', 'b10']);
  });

  it('sorts a listing once', () => {
    const list = [entry('b'), entry('a')];
    const first = sortEntries(list);
    expect(sortEntries(list)).toBe(first);
    // Another listing (read again, changed) is sorted again.
    expect(sortEntries([...list])).not.toBe(first);
  });
});

describe('widestRow', () => {
  afterEach(() => vi.restoreAllMocks());

  it('measures each name once and adds the indent of its row', () => {
    const measured: string[] = [];
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      measured.push(this.textContent);
      return { width: this.textContent.length * 10 } as DOMRect;
    });
    const host = document.createElement('div');
    const widths = new Map<string, number>();
    const rows = [
      { entry: entry('abc'), depth: 0, open: false, loading: false },
      { entry: entry('a'), depth: 3, open: false, loading: false },
    ];
    const base = widestRow(host, [], widths);
    expect(widestRow(host, rows, widths)).toBe(base + 52);
    expect(measured).toEqual(['abc', 'a']);
    // Rows that come back (and names seen before) are not measured again.
    measured.length = 0;
    expect(widestRow(host, [...rows, { ...rows[0]!, depth: 2 }], widths)).toBe(base + 58);
    expect(measured).toEqual([]);
    expect(host.childElementCount).toBe(0);
  });
});

describe('expanded folders', () => {
  it('are pruned per tree and cleared', () => {
    clearExpanded();
    collapseAll('a');
    collapseAll('b');
    pruneExpanded((id) => id !== 'a');
    expect(expandedOf('a')).toBeUndefined();
    expect(expandedOf('b')).toEqual([]);
    clearExpanded();
    expect(expandedOf('b')).toBeUndefined();
  });
});
