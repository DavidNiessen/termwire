// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { arrowDirection, listStep, nearestInDirection, stepRegion, type Box } from './keyNav';

describe('list steps', () => {
  it('moves with the arrows of the orientation and wraps around', () => {
    expect(listStep('ArrowRight', 0, 3, 'horizontal')).toBe(1);
    expect(listStep('ArrowRight', 2, 3, 'horizontal')).toBe(0);
    expect(listStep('ArrowLeft', 0, 3, 'horizontal')).toBe(2);
    expect(listStep('ArrowDown', 0, 3, 'horizontal')).toBeNull();
    expect(listStep('ArrowDown', 1, 3, 'vertical')).toBe(2);
    expect(listStep('ArrowLeft', 1, 3, 'vertical')).toBeNull();
    expect(listStep('ArrowUp', 1, 3, 'both')).toBe(0);
    expect(listStep('ArrowRight', 1, 3, 'both')).toBe(2);
  });

  it('stops at the ends without wrapping', () => {
    expect(listStep('ArrowRight', 2, 3, 'horizontal', false)).toBe(2);
    expect(listStep('ArrowLeft', 0, 3, 'horizontal', false)).toBe(0);
  });

  it('goes to the first and last item with Home and End, and into the list from outside', () => {
    expect(listStep('Home', 2, 3, 'vertical')).toBe(0);
    expect(listStep('End', 0, 3, 'vertical')).toBe(2);
    expect(listStep('ArrowDown', -1, 3, 'vertical')).toBe(0);
    expect(listStep('ArrowUp', -1, 3, 'vertical')).toBe(2);
    expect(listStep('Enter', 0, 3, 'vertical')).toBeNull();
    expect(listStep('ArrowDown', 0, 0, 'vertical')).toBeNull();
  });
});

describe('regions', () => {
  const regions = ['tabs', 'explorer', 'main', 'sidePanel'];

  it('cycles forward and back, wrapping around', () => {
    expect(stepRegion(regions, 'tabs', 1)).toBe('explorer');
    expect(stepRegion(regions, 'sidePanel', 1)).toBe('tabs');
    expect(stepRegion(regions, 'tabs', -1)).toBe('sidePanel');
    expect(stepRegion(regions, 'main', -1)).toBe('explorer');
  });

  it('starts at the first or last region from outside them', () => {
    expect(stepRegion(regions, null, 1)).toBe('tabs');
    expect(stepRegion(regions, null, -1)).toBe('sidePanel');
    expect(stepRegion(regions, 'gone', 1)).toBe('tabs');
    expect(stepRegion([], null, 1)).toBeNull();
  });
});

describe('grids', () => {
  // Three cards per row, 100×50 with gaps of 10; a fourth card alone on the second row.
  const box = (col: number, row: number): Box => ({
    left: col * 110,
    top: row * 60,
    width: 100,
    height: 50,
  });
  const grid = [box(0, 0), box(1, 0), box(2, 0), box(0, 1)];

  it('finds the card above, below and beside', () => {
    expect(nearestInDirection(grid, 0, 'down')).toBe(3);
    expect(nearestInDirection(grid, 3, 'up')).toBe(0);
    expect(nearestInDirection(grid, 0, 'right')).toBe(1);
    expect(nearestInDirection(grid, 1, 'left')).toBe(0);
    // From the end of the first row down: the card of the next row nearest to it.
    expect(nearestInDirection(grid, 2, 'down')).toBe(3);
  });

  it('finds nothing past the edge', () => {
    expect(nearestInDirection(grid, 0, 'up')).toBeNull();
    expect(nearestInDirection(grid, 2, 'right')).toBeNull();
    expect(nearestInDirection(grid, 3, 'down')).toBeNull();
    expect(nearestInDirection(grid, 9, 'down')).toBeNull();
  });

  it('prefers the card straight ahead over a nearer one to the side', () => {
    const boxes: Box[] = [
      { left: 0, top: 0, width: 100, height: 40 },
      { left: 200, top: 50, width: 100, height: 40 },
      { left: 0, top: 120, width: 100, height: 40 },
    ];
    expect(nearestInDirection(boxes, 0, 'down')).toBe(2);
  });

  it('reads arrow keys', () => {
    expect(arrowDirection('ArrowUp')).toBe('up');
    expect(arrowDirection('ArrowLeft')).toBe('left');
    expect(arrowDirection('a')).toBeNull();
  });
});
