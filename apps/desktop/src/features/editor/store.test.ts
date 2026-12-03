// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it } from 'vitest';

import {
  docKey,
  dropPane,
  ensurePane,
  moveDoc,
  openDocIds,
  paneState,
  removeFromPane,
  reorderDoc,
  resetEditor,
  showDoc,
  useEditor,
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
    ensurePane('p', null);
    showDoc('p', 'a', true);
    showDoc('p', 'b', true);
    let p = paneState('p');
    expect(p?.docs).toEqual(['b']);
    expect(p?.preview).toBe('b');
    showDoc('p', 'b', false);
    showDoc('p', 'c', true);
    p = paneState('p');
    expect(p?.docs).toEqual(['b', 'c']);
    expect(p?.active).toBe('c');
  });

  it('activates the neighbour of a closed document', () => {
    ensurePane('p', null);
    for (const d of ['a', 'b', 'c']) showDoc('p', d, false);
    showDoc('p', 'b', false);
    removeFromPane('p', 'b');
    expect(paneState('p')?.docs).toEqual(['a', 'c']);
    expect(paneState('p')?.active).toBe('c');
    removeFromPane('p', 'c');
    removeFromPane('p', 'a');
    expect(paneState('p')).toEqual({ root: null, docs: [], active: null, preview: null });
  });

  it('reorders documents and moves them between panes', () => {
    ensurePane('left', null);
    ensurePane('right', null);
    for (const d of ['a', 'b', 'c']) showDoc('left', d, false);
    reorderDoc('left', 'c', 'a');
    expect(paneState('left')?.docs).toEqual(['c', 'a', 'b']);
    showDoc('right', 'x', true);
    moveDoc('left', 'right', 'a', 'x');
    expect(paneState('left')?.docs).toEqual(['c', 'b']);
    expect(paneState('right')?.docs).toEqual(['a', 'x']);
    expect(paneState('right')?.active).toBe('a');
    // The same pane: a reorder.
    moveDoc('right', 'right', 'a', null);
    expect(paneState('right')?.docs).toEqual(['x', 'a']);
  });

  it('frees documents of a closed pane unless another one shows them', () => {
    ensurePane('t1', null);
    ensurePane('t2', null);
    showDoc('t1', 'shared', false);
    showDoc('t1', 'mine', false);
    showDoc('t2', 'shared', false);
    expect(dropPane('t1')).toEqual(['mine']);
    expect(openDocIds()).toEqual(new Set(['shared']));
    expect(useEditor.getState().panes.t1).toBeUndefined();
  });
});
