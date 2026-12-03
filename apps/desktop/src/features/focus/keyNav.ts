// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Keyboard navigation without the mouse: which item of a list or grid an arrow key moves to,
 * and which region of the window F6 moves to. Pure functions; the DOM side is in `regions.ts`
 * and `arrowFocus.ts`.
 */

export type Orientation = 'horizontal' | 'vertical' | 'both';

/**
 * The index an arrow, Home or End key moves to in a list of `count` items (focus on `index`),
 * as in the WAI-ARIA tabs and listbox patterns: the arrows of the list's orientation step
 * (wrapping around when `loop`), Home and End go to the first and last item. `null` for keys
 * that do not move.
 */
export function listStep(
  key: string,
  index: number,
  count: number,
  orientation: Orientation,
  loop = true,
): number | null {
  if (count <= 0) return null;
  const back =
    (orientation !== 'vertical' && key === 'ArrowLeft') ||
    (orientation !== 'horizontal' && key === 'ArrowUp');
  const fwd =
    (orientation !== 'vertical' && key === 'ArrowRight') ||
    (orientation !== 'horizontal' && key === 'ArrowDown');
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (!back && !fwd) return null;
  // From outside the list (nothing in it focused), the first or last item.
  if (index < 0 || index >= count) return fwd ? 0 : count - 1;
  const next = index + (fwd ? 1 : -1);
  if (next >= 0 && next < count) return next;
  return loop ? (next + count) % count : index;
}

/**
 * The region after (`delta` 1) or before (-1) `current` in `regions` (the window's regions in
 * reading order), wrapping around; from outside every region, the first or the last one.
 */
export function stepRegion<T>(regions: readonly T[], current: T | null, delta: 1 | -1): T | null {
  if (regions.length === 0) return null;
  const i = current === null ? -1 : regions.indexOf(current);
  if (i < 0) return (delta > 0 ? regions[0] : regions[regions.length - 1]) ?? null;
  return regions[(i + delta + regions.length) % regions.length] ?? null;
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export type ArrowDirection = 'left' | 'right' | 'up' | 'down';

/** The direction of an arrow key, if `key` is one. */
export function arrowDirection(key: string): ArrowDirection | null {
  switch (key) {
    case 'ArrowLeft':
      return 'left';
    case 'ArrowRight':
      return 'right';
    case 'ArrowUp':
      return 'up';
    case 'ArrowDown':
      return 'down';
    default:
      return null;
  }
}

/**
 * The box nearest to box `from` in direction `dir` (a grid of cards, wrapped rows): among the
 * boxes that lie wholly beyond its edge on that side, the one whose centre is closest, where
 * being off to the side counts double. `null` if there is none.
 */
export function nearestInDirection(
  boxes: readonly Box[],
  from: number,
  dir: ArrowDirection,
): number | null {
  const a = boxes[from];
  if (!a) return null;
  const ax = a.left + a.width / 2;
  const ay = a.top + a.height / 2;
  // A pixel of slack: neighbours in a grid may overlap by a rounding error.
  const slack = 1;
  let best: number | null = null;
  let bestScore = Infinity;
  boxes.forEach((b, i) => {
    if (i === from) return;
    const bx = b.left + b.width / 2;
    const by = b.top + b.height / 2;
    let main: number;
    let cross: number;
    switch (dir) {
      case 'left':
        if (b.left + b.width > a.left + slack) return;
        main = ax - bx;
        cross = Math.abs(by - ay);
        break;
      case 'right':
        if (b.left < a.left + a.width - slack) return;
        main = bx - ax;
        cross = Math.abs(by - ay);
        break;
      case 'up':
        if (b.top + b.height > a.top + slack) return;
        main = ay - by;
        cross = Math.abs(bx - ax);
        break;
      case 'down':
        if (b.top < a.top + a.height - slack) return;
        main = by - ay;
        cross = Math.abs(bx - ax);
        break;
    }
    const score = main + cross * 2;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  });
  return best;
}
