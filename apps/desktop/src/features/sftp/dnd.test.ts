// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import {
  activeDrop,
  caseInsensitiveDir,
  dropTargetFromElement,
  findConflicts,
  physicalToClient,
  validateDrop,
  type DropSource,
} from './dnd';

const L = { tabId: 't1', side: 'left' } as const;
const R = { tabId: 't1', side: 'right' } as const;
const left = (paths: string[], fsKey = 'local'): DropSource => ({ pane: L, fsKey, paths });

describe('drop validation', () => {
  it('moves within a pane and copies between panes', () => {
    const from = left(['/home/you/a.txt', '/home/you/docs']);
    expect(validateDrop(from, L, 'local', '/home/you/Projects')).toBe('move');
    expect(validateDrop(from, R, 'host:1', '/srv')).toBe('copy');
    // Both panes on the same file system: still a copy (streamed through the queue).
    expect(validateDrop(from, R, 'local', '/home/you/Projects')).toBe('copy');
    // The same side of another file explorer tab is another pane.
    expect(validateDrop(from, { tabId: 't2', side: 'left' }, 'local', '/tmp')).toBe('copy');
  });

  it('refuses a folder onto itself or into its descendants', () => {
    const from = left(['/home/you/a.txt', '/home/you/docs']);
    expect(validateDrop(from, L, 'local', '/home/you/docs')).toBeNull();
    expect(validateDrop(from, L, 'local', '/home/you/docs/sub/deeper')).toBeNull();
    expect(validateDrop(from, R, 'local', '/home/you/docs/sub')).toBeNull();
    // A sibling whose name merely starts the same way is fine.
    expect(validateDrop(from, L, 'local', '/home/you/docs2')).toBe('move');
    // The same path on another host is a different folder.
    expect(validateDrop(from, R, 'host:1', '/home/you/docs')).toBe('copy');
  });

  it('ignores drops onto the folder the items are already in', () => {
    const from = left(['/home/you/a.txt', '/home/you/b.txt']);
    expect(validateDrop(from, L, 'local', '/home/you')).toBeNull();
    expect(validateDrop(from, L, 'local', '/home/you/')).toBeNull();
    // Moving up via the breadcrumb is allowed.
    expect(validateDrop(from, L, 'local', '/home')).toBe('move');
    // Mixed parents: some items still move.
    expect(validateDrop(left(['/home/you/a', '/tmp/b']), L, 'local', '/home/you')).toBe('move');
  });

  it('handles Windows paths case-insensitively', () => {
    const from = left(['C:\\Users\\Me\\Docs']);
    expect(validateDrop(from, L, 'local', 'c:\\users\\me\\docs\\x')).toBeNull();
    expect(validateDrop(from, L, 'local', 'C:\\Users\\Me')).toBeNull();
    expect(validateDrop(from, L, 'local', 'D:\\')).toBe('move');
  });

  it('treats OS drops as copies and still prevents a folder into itself', () => {
    const os: DropSource = { pane: 'os', fsKey: 'local', paths: ['C:\\Users\\Me\\Pics'] };
    expect(validateDrop(os, R, 'host:1', '/home/deploy')).toBe('copy');
    expect(validateDrop(os, L, 'local', 'C:\\Users\\Me\\Pics\\2024')).toBeNull();
    expect(validateDrop(os, L, 'local', 'C:\\Users\\Me')).toBeNull();
    expect(validateDrop(os, L, 'local', 'C:\\Temp')).toBe('copy');
  });

  it('rejects empty drops', () => {
    expect(validateDrop(left([]), L, 'local', '/x')).toBeNull();
    expect(validateDrop(left(['/a']), L, 'local', '')).toBeNull();
  });
});

describe('drop targets', () => {
  it('resolves the innermost folder inside a pane', () => {
    document.body.innerHTML = `
      <div data-explorer-tab="t1">
        <section data-drop-side="right" data-drop-path="/home/deploy">
          <nav><button id="crumb" data-drop-path="/home">home</button></nav>
          <div id="row" data-drop-path="/home/deploy/app"><span id="name">app</span></div>
          <div id="file"><span id="fname">a.txt</span></div>
        </section>
      </div>
      <section data-drop-side="left" data-drop-path="/tmp"><span id="stray">x</span></section>
      <div id="outside" data-drop-path="/x"></div>`;
    const el = (id: string) => document.getElementById(id);
    expect(dropTargetFromElement(el('name'))).toEqual({ ...R, path: '/home/deploy/app' });
    expect(dropTargetFromElement(el('fname'))).toEqual({ ...R, path: '/home/deploy' });
    expect(dropTargetFromElement(el('crumb'))).toEqual({ ...R, path: '/home' });
    expect(dropTargetFromElement(el('outside'))).toBeNull();
    // A pane outside a file explorer tab is no target.
    expect(dropTargetFromElement(el('stray'))).toBeNull();
    expect(dropTargetFromElement(null)).toBeNull();
  });

  it('converts physical drop positions to CSS pixels', () => {
    expect(physicalToClient({ x: 300, y: 150 }, 1.5)).toEqual({ x: 200, y: 100 });
    expect(physicalToClient({ x: 10, y: 20 }, 0)).toEqual({ x: 10, y: 20 });
  });

  it('reports only valid targets as active', () => {
    const target = { ...L, path: '/a' };
    expect(activeDrop({ drag: null, os: { paths: ['/x'], target, op: null } })).toBeNull();
    expect(activeDrop({ drag: null, os: { paths: ['/x'], target, op: 'copy' } })).toEqual({
      ...target,
      op: 'copy',
    });
  });
});

describe('name conflicts', () => {
  it('finds existing names, case-insensitively for Windows folders', () => {
    expect(findConflicts(['a.txt', 'B.txt', 'c'], ['A.txt', 'b.txt', 'c'], false)).toEqual(['c']);
    expect(findConflicts(['a.txt', 'B.txt', 'd'], ['A.txt', 'b.txt'], true)).toEqual([
      'a.txt',
      'B.txt',
    ]);
    expect(caseInsensitiveDir('local', 'C:\\Users')).toBe(true);
    expect(caseInsensitiveDir('local', '/home/you')).toBe(false);
    expect(caseInsensitiveDir('host:1', 'C:\\Users')).toBe(false);
  });
});
