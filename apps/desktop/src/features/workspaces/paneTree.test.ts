// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import {
  deserializeLayout,
  dropPreview,
  dropZoneAt,
  equalize,
  focusAfterClose,
  gridLayout,
  insertAt,
  layoutRects,
  leaf,
  leaves,
  moveDivider,
  moveLeaf,
  neighbour,
  normalize,
  reinsertLeaf,
  removeLeaf,
  renameLeaves,
  replaceLeaf,
  resizePane,
  serializeLayout,
  setSizes,
  spotOf,
  type PaneNode,
} from './paneTree';

const row = (...children: PaneNode[]): PaneNode => ({
  type: 'split',
  direction: 'row',
  children,
  sizes: children.map(() => 1 / children.length),
});
const col = (...children: PaneNode[]): PaneNode => ({
  type: 'split',
  direction: 'column',
  children,
  sizes: children.map(() => 1 / children.length),
});

/** A | (B over C) */
const abc = row(leaf('a'), col(leaf('b'), leaf('c')));

describe('splitting', () => {
  it('splits a single pane in the given direction', () => {
    expect(insertAt(leaf('a'), 'a', 'right', leaf('b'))).toEqual(row(leaf('a'), leaf('b')));
    expect(insertAt(leaf('a'), 'a', 'top', leaf('b'))).toEqual(col(leaf('b'), leaf('a')));
  });

  it('adds a sibling in a split of the same direction, sharing the target’s space', () => {
    const t = insertAt(row(leaf('a'), leaf('b')), 'a', 'right', leaf('n'));
    expect(leaves(t)).toEqual(['a', 'n', 'b']);
    expect(t.type === 'split' && t.sizes).toEqual([0.25, 0.25, 0.5]);
  });

  it('nests a split in the other direction', () => {
    const t = insertAt(row(leaf('a'), leaf('b')), 'b', 'bottom', leaf('n'));
    expect(t).toEqual(row(leaf('a'), col(leaf('b'), leaf('n'))));
  });

  it('inserts whole subtrees and flattens same-direction splits', () => {
    const t = insertAt(leaf('a'), 'a', 'left', row(leaf('x'), leaf('y')));
    expect(t.type === 'split' && t.direction).toBe('row');
    expect(leaves(t)).toEqual(['x', 'y', 'a']);
    expect(t.type === 'split' && t.sizes).toEqual([0.25, 0.25, 0.5]);
  });
});

describe('closing', () => {
  it('gives the space to the previous sibling and collapses single children', () => {
    const t = removeLeaf(row(leaf('a'), leaf('b'), leaf('c')), 'b');
    expect(t?.type === 'split' && t.sizes.map((s) => s.toFixed(3))).toEqual(['0.667', '0.333']);
    expect(removeLeaf(abc, 'b')).toEqual(row(leaf('a'), leaf('c')));
    expect(removeLeaf(leaf('a'), 'a')).toBeNull();
  });

  it('gives the space of a first child to the next one', () => {
    const t = removeLeaf(row(leaf('a'), leaf('b'), leaf('c')), 'a');
    expect(t?.type === 'split' && t.sizes.map((s) => s.toFixed(3))).toEqual(['0.667', '0.333']);
  });

  it('focuses the nearest pane of the sibling', () => {
    expect(focusAfterClose(abc, 'a')).toBe('b');
    expect(focusAfterClose(abc, 'c')).toBe('b');
    expect(focusAfterClose(row(col(leaf('x'), leaf('y')), leaf('z')), 'z')).toBe('y');
    expect(focusAfterClose(leaf('a'), 'a')).toBeNull();
  });
});

describe('moving', () => {
  it('swaps on the centre and moves next to the target on an edge', () => {
    expect(leaves(moveLeaf(abc, 'a', 'c', 'center'))).toEqual(['c', 'b', 'a']);
    const t = moveLeaf(abc, 'a', 'c', 'right');
    expect(t).toEqual(col(leaf('b'), row(leaf('c'), leaf('a'))));
  });

  it('ignores moves onto itself or unknown panes', () => {
    expect(moveLeaf(abc, 'a', 'a', 'left')).toBe(abc);
    expect(moveLeaf(abc, 'zz', 'a', 'left')).toBe(abc);
  });

  it('replaces a pane with a subtree', () => {
    expect(leaves(replaceLeaf(abc, 'b', row(leaf('x'), leaf('y'))))).toEqual(['a', 'x', 'y', 'c']);
  });
});

describe('resizing', () => {
  it('moves a divider within the minimum sizes', () => {
    expect(moveDivider([0.5, 0.5], 0, 0.2).map((s) => s.toFixed(2))).toEqual(['0.70', '0.30']);
    expect(moveDivider([0.5, 0.5], 0, 0.9, 0.1).map((s) => s.toFixed(2))).toEqual(['0.90', '0.10']);
    expect(moveDivider([0.5, 0.5], 0, -0.9, 0.1).map((s) => s.toFixed(2))).toEqual([
      '0.10',
      '0.90',
    ]);
    expect(moveDivider([0.5, 0.5], 3, 0.1)).toEqual([0.5, 0.5]);
  });

  it('moves the nearest divider in the arrow direction, like tmux', () => {
    const sizes = (t: PaneNode) => (t.type === 'split' ? t.sizes.map((s) => s.toFixed(2)) : []);
    // `a` has a neighbour on the right: right grows it, left shrinks it.
    expect(sizes(resizePane(abc, 'a', 'right', 0.1))).toEqual(['0.60', '0.40']);
    expect(sizes(resizePane(abc, 'a', 'left', 0.1))).toEqual(['0.40', '0.60']);
    // `b` is in the right column: right moves its left border right (it shrinks).
    expect(sizes(resizePane(abc, 'b', 'right', 0.1))).toEqual(['0.60', '0.40']);
    // Up / down move the divider between `b` and `c`.
    const t = resizePane(abc, 'c', 'up', 0.1);
    expect(t.type === 'split' && sizes(t.children[1] ?? leaf('x'))).toEqual(['0.40', '0.60']);
    // No vertical split around `a`: nothing changes.
    expect(resizePane(abc, 'a', 'down', 0.1)).toEqual(abc);
  });

  it('sets the sizes of one split and equalizes all', () => {
    const t = setSizes(abc, [1], [3, 1]);
    expect(t.type === 'split' && t.children[1]?.type === 'split' && t.children[1].sizes).toEqual([
      0.75, 0.25,
    ]);
    expect(equalize(t)).toEqual(abc);
  });
});

describe('geometry', () => {
  it('lays the tree out in a rectangle', () => {
    const r = layoutRects(abc, { x: 0, y: 0, width: 200, height: 100 });
    expect(r.get('a')).toEqual({ x: 0, y: 0, width: 100, height: 100 });
    expect(r.get('c')).toEqual({ x: 100, y: 50, width: 100, height: 50 });
  });

  it('finds the neighbour in a direction', () => {
    expect(neighbour(abc, 'a', 'right')).toBe('b');
    expect(neighbour(abc, 'c', 'left')).toBe('a');
    expect(neighbour(abc, 'c', 'up')).toBe('b');
    expect(neighbour(abc, 'b', 'down')).toBe('c');
    expect(neighbour(abc, 'a', 'left')).toBeNull();
    expect(neighbour(abc, 'b', 'up')).toBeNull();
    // A 2×2 grid: right from bottom-left goes to bottom-right.
    const grid = gridLayout(['1', '2', '3', '4']);
    expect(grid && neighbour(grid, '3', 'right')).toBe('4');
    expect(grid && neighbour(grid, '2', 'down')).toBe('4');
  });

  it('picks the drop zone by the nearest edge, the middle being the centre', () => {
    const r = { x: 100, y: 100, width: 400, height: 200 };
    expect(dropZoneAt(r, 300, 200)).toBe('center');
    expect(dropZoneAt(r, 110, 200)).toBe('left');
    expect(dropZoneAt(r, 490, 200)).toBe('right');
    expect(dropZoneAt(r, 300, 105)).toBe('top');
    expect(dropZoneAt(r, 300, 295)).toBe('bottom');
    // Corners go to the relatively nearer edge.
    expect(dropZoneAt(r, 130, 105)).toBe('top');
  });

  it('previews the half a drop fills', () => {
    const r = { x: 0, y: 0, width: 100, height: 50 };
    expect(dropPreview(r, 'right')).toEqual({ x: 50, y: 0, width: 50, height: 50 });
    expect(dropPreview(r, 'bottom')).toEqual({ x: 0, y: 25, width: 100, height: 25 });
    expect(dropPreview(r, 'center')).toEqual(r);
  });
});

describe('layouts', () => {
  it('builds a grid', () => {
    expect(gridLayout([])).toBeNull();
    expect(gridLayout(['a'])).toEqual(leaf('a'));
    expect(gridLayout(['a', 'b'])).toEqual(row(leaf('a'), leaf('b')));
    expect(gridLayout(['a', 'b', 'c'])).toEqual(col(row(leaf('a'), leaf('b')), leaf('c')));
  });

  it('normalizes bad sizes and nesting', () => {
    const bad: PaneNode = {
      type: 'split',
      direction: 'row',
      children: [leaf('a'), { type: 'split', direction: 'row', children: [leaf('b')], sizes: [] }],
      sizes: [Number.NaN, 2],
    };
    expect(normalize(bad)).toEqual(row(leaf('a'), leaf('b')));
  });

  it('round-trips through the saved form', () => {
    const t = setSizes(abc, [], [0.3, 0.7]);
    const order = leaves(t);
    const saved = serializeLayout(t, order);
    expect(saved).toEqual({
      type: 'split',
      direction: 'row',
      sizes: [0.3, 0.7],
      children: [
        { type: 'leaf', pane: 0 },
        {
          type: 'split',
          direction: 'column',
          sizes: [0.5, 0.5],
          children: [
            { type: 'leaf', pane: 1 },
            { type: 'leaf', pane: 2 },
          ],
        },
      ],
    });
    expect(deserializeLayout(saved, ['x', 'y', 'z'])).toEqual(
      setSizes(row(leaf('x'), col(leaf('y'), leaf('z'))), [], [0.3, 0.7]),
    );
  });

  it('leaves out panes that are not saved', () => {
    expect(serializeLayout(abc, ['a', 'c'])).toEqual({
      type: 'split',
      direction: 'row',
      sizes: [0.5, 0.5],
      children: [
        { type: 'leaf', pane: 0 },
        { type: 'leaf', pane: 1 },
      ],
    });
  });

  it('falls back to a grid for malformed layouts and adds missing panes', () => {
    expect(deserializeLayout(undefined, ['a', 'b'])).toEqual(row(leaf('a'), leaf('b')));
    expect(deserializeLayout({ type: 'leaf', pane: 7 }, ['a', 'b'])).toEqual(
      row(leaf('a'), leaf('b')),
    );
    expect(
      deserializeLayout(
        {
          type: 'split',
          direction: 'row',
          children: [
            { type: 'leaf', pane: 0 },
            { type: 'leaf', pane: 0 },
          ],
        },
        ['a', 'b'],
      ),
    ).toEqual(row(leaf('a'), leaf('b')));
    expect(deserializeLayout({ type: 'leaf', pane: 1 }, ['a', 'b', 'c'])).toEqual(
      row(leaf('b'), leaf('a'), leaf('c')),
    );
  });
});

/** A split with its own sizes. */
const sized = (
  direction: 'row' | 'column',
  sizes: number[],
  ...children: PaneNode[]
): PaneNode => ({
  type: 'split',
  direction,
  children,
  sizes,
});

/** `tree` with its sizes rounded, to compare trees computed in different ways. */
function rounded(tree: PaneNode | null): PaneNode | null {
  if (!tree || tree.type === 'leaf') return tree;
  return {
    ...tree,
    sizes: tree.sizes.map((x) => Math.round(x * 1e6) / 1e6),
    children: tree.children.map((c) => rounded(c) ?? c),
  };
}

describe('reopening closed panes', () => {
  // Trees with nested splits of both directions, uneven sizes, and splits that collapse or
  // merge into their parent when a pane closes.
  const trees: PaneNode[] = [
    sized('row', [0.3, 0.7], leaf('a'), leaf('b')),
    sized('row', [0.2, 0.5, 0.3], leaf('a'), leaf('b'), leaf('c')),
    sized(
      'row',
      [0.25, 0.75],
      leaf('a'),
      sized('column', [0.6, 0.4], leaf('b'), sized('row', [0.1, 0.9], leaf('c'), leaf('d'))),
    ),
    sized(
      'column',
      [0.4, 0.35, 0.25],
      sized('row', [0.5, 0.5], leaf('a'), leaf('b')),
      leaf('c'),
      sized(
        'row',
        [0.2, 0.3, 0.5],
        leaf('d'),
        sized('column', [0.7, 0.3], leaf('e'), leaf('f')),
        leaf('g'),
      ),
    ),
  ];

  it('puts every pane back exactly where it was, right after it closed', () => {
    for (const tree of trees) {
      for (const id of leaves(tree)) {
        const spot = spotOf(tree, id);
        expect(spot, id).not.toBeNull();
        const without = removeLeaf(tree, id);
        expect(without).not.toBeNull();
        if (!spot || !without) continue;
        expect(
          rounded(reinsertLeaf(without, id, spot)),
          `${id} in ${JSON.stringify(tree)}`,
        ).toEqual(rounded(tree));
      }
    }
  });

  it('remembers the sibling and the share of their room', () => {
    const tree = sized('row', [0.2, 0.5, 0.3], leaf('a'), leaf('b'), leaf('c'));
    // The room goes to the pane before it; the first pane's to the one after it.
    expect(spotOf(tree, 'b')).toEqual({
      sibling: ['a'],
      before: false,
      direction: 'row',
      share: 0.5 / 0.7,
    });
    expect(spotOf(tree, 'a')).toEqual({
      sibling: ['b'],
      before: true,
      direction: 'row',
      share: 0.2 / 0.7,
    });
    expect(spotOf(leaf('a'), 'a')).toBeNull();
    expect(spotOf(tree, 'x')).toBeNull();
  });

  it('keeps the share after the split was resized, beside the resized sibling', () => {
    const tree = sized(
      'row',
      [0.5, 0.5],
      leaf('a'),
      sized('column', [0.5, 0.5], leaf('b'), leaf('c')),
    );
    const spot = spotOf(tree, 'c');
    if (!spot) throw new Error('no spot');
    // `b` took the whole column, then the split was resized.
    const resized = sized('row', [0.7, 0.3], leaf('a'), leaf('b'));
    expect(rounded(reinsertLeaf(resized, 'c', spot))).toEqual(
      rounded(
        sized('row', [0.7, 0.3], leaf('a'), sized('column', [0.5, 0.5], leaf('b'), leaf('c'))),
      ),
    );
  });

  it('goes next to the sibling panes left when they were split up or closed', () => {
    const tree = sized(
      'row',
      [0.5, 0.5],
      sized('column', [0.5, 0.5], leaf('a'), leaf('b')),
      leaf('c'),
    );
    const spot = spotOf(tree, 'c');
    if (!spot) throw new Error('no spot');
    expect(spot.sibling).toEqual(['a', 'b']);
    // `b` closed too: next to `a`.
    expect(rounded(reinsertLeaf(leaf('a'), 'c', spot))).toEqual(
      rounded(sized('row', [0.5, 0.5], leaf('a'), leaf('c'))),
    );
    // A pane was put between them since: right of the last one, alone.
    const mixed = sized('column', [1 / 3, 1 / 3, 1 / 3], leaf('a'), leaf('x'), leaf('b'));
    expect(rounded(reinsertLeaf(mixed, 'c', spot))).toEqual(
      rounded(
        sized(
          'column',
          [1 / 3, 1 / 3, 1 / 3],
          leaf('a'),
          leaf('x'),
          sized('row', [0.5, 0.5], leaf('b'), leaf('c')),
        ),
      ),
    );
    // None of them is left: beside the whole split, on its side.
    expect(rounded(reinsertLeaf(leaf('z'), 'c', spot))).toEqual(
      rounded(sized('row', [0.5, 0.5], leaf('z'), leaf('c'))),
    );
  });

  it('keeps shares within bounds', () => {
    const spot = { sibling: ['a'], before: true, direction: 'row' as const, share: Number.NaN };
    expect(reinsertLeaf(leaf('a'), 'b', spot)).toEqual(
      sized('row', [0.5, 0.5], leaf('b'), leaf('a')),
    );
    const tiny = reinsertLeaf(leaf('a'), 'b', { ...spot, share: 0 });
    expect(tiny.type === 'split' && tiny.sizes[0]).toBeCloseTo(0.05);
  });

  it('renames panes and leaves out those it does not name', () => {
    const tree = sized('row', [0.2, 0.3, 0.5], leaf('a'), leaf('b'), leaf('c'));
    expect(
      rounded(
        renameLeaves(
          tree,
          new Map([
            ['a', 'x'],
            ['c', 'z'],
          ]),
        ),
      ),
    ).toEqual(rounded(sized('row', [0.2 / 0.7, 0.5 / 0.7], leaf('x'), leaf('z'))));
    expect(renameLeaves(tree, new Map([['b', 'y']]))).toEqual(leaf('y'));
    expect(renameLeaves(tree, new Map())).toBeNull();
  });
});
