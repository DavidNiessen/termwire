// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it } from 'vitest';

import {
  docKey,
  dropWorkspace,
  ensureWorkspace,
  moveDoc,
  openDocIds,
  removeFromGroup,
  resetEditor,
  showDoc,
  splitGroup,
  useEditor,
  workspace,
} from './store';

const ref = (path: string) => ({ source: { type: 'local' as const }, path });

describe('editor store', () => {
  beforeEach(() => resetEditor());

  it('keys documents by source and path', () => {
    expect(docKey(ref('/a'))).not.toBe(
      docKey({ source: { type: 'remote', hostId: 'h' }, path: '/a' }),
    );
  });

  it('replaces the preview document and pins documents opened for good', () => {
    ensureWorkspace('t', null);
    showDoc('t', 'a', true);
    showDoc('t', 'b', true);
    let g = workspace('t')?.groups[0];
    expect(g?.docs).toEqual(['b']);
    expect(g?.preview).toBe('b');
    showDoc('t', 'b', false);
    showDoc('t', 'c', true);
    g = workspace('t')?.groups[0];
    expect(g?.docs).toEqual(['b', 'c']);
    expect(g?.active).toBe('c');
  });

  it('splits, moves and removes empty groups', () => {
    ensureWorkspace('t', null);
    showDoc('t', 'a', false);
    showDoc('t', 'b', false);
    const right = splitGroup('t');
    expect(right).not.toBeNull();
    expect(workspace('t')?.groups).toHaveLength(2);
    const left = workspace('t')?.groups[0]?.id ?? '';
    moveDoc('t', 'a', left, right ?? '', null);
    expect(workspace('t')?.groups[1]?.docs).toEqual(['b', 'a']);
    removeFromGroup('t', left, 'b');
    expect(workspace('t')?.groups).toHaveLength(1);
    expect(workspace('t')?.sizes).toEqual([1]);
  });

  it('frees documents of a closed workspace unless another one shows them', () => {
    ensureWorkspace('t1', null);
    ensureWorkspace('t2', null);
    showDoc('t1', 'shared', false);
    showDoc('t1', 'mine', false);
    showDoc('t2', 'shared', false);
    expect(dropWorkspace('t1')).toEqual(['mine']);
    expect(openDocIds()).toEqual(new Set(['shared']));
    expect(useEditor.getState().workspaces.t1).toBeUndefined();
  });
});
