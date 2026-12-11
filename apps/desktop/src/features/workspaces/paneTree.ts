// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The pane tree of a split tab. A split lays its children out side by side (`row`) or stacked
 * (`column`) with relative sizes that sum to 1; a leaf is one terminal, named by its tab id.
 *
 * Every operation here is pure: it returns a new, normalized tree (no splits with a single
 * child, no split directly inside a split of the same direction, valid sizes).
 */

export type SplitDirection = 'row' | 'column';

export type PaneNode =
  | { type: 'leaf'; id: string }
  | { type: 'split'; direction: SplitDirection; children: PaneNode[]; sizes: number[] };

/** Where a pane goes relative to another one. */
export type Side = 'left' | 'right' | 'top' | 'bottom';
/** Where a dragged pane or tab lands on a pane: one of its edges, or the centre (swap). */
export type DropZone = Side | 'center';
/** A direction to move focus or a divider in. */
export type Direction = 'left' | 'right' | 'up' | 'down';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Saved form of a tree (matches the core's `PaneLayout`): leaves refer to panes by index. */
export type SavedLayout =
  | { type: 'leaf'; pane: number }
  | { type: 'split'; direction: SplitDirection; children: SavedLayout[]; sizes: number[] };

/** The most panes one tab can hold. */
export const MAX_PANES = 16;

export function leaf(id: string): PaneNode {
  return { type: 'leaf', id };
}

/** Pane ids in reading order (left to right, top to bottom). */
export function leaves(node: PaneNode): string[] {
  return node.type === 'leaf' ? [node.id] : node.children.flatMap(leaves);
}

export function contains(node: PaneNode, id: string): boolean {
  return node.type === 'leaf' ? node.id === id : node.children.some((c) => contains(c, id));
}

/** Sizes that are positive, finite and sum to 1 (equal shares if they are unusable). */
function fixSizes(sizes: readonly number[], n: number): number[] {
  const ok = sizes.length === n && sizes.every((s) => Number.isFinite(s) && s > 0);
  if (!ok) return Array.from({ length: n }, () => 1 / n);
  const sum = sizes.reduce((a, b) => a + b, 0);
  return sizes.map((s) => s / sum);
}

/** Collapses single-child splits, merges nested splits of the same direction, fixes sizes. */
export function normalize(node: PaneNode): PaneNode {
  if (node.type === 'leaf') return node;
  const own = fixSizes(node.sizes, node.children.length);
  const children: PaneNode[] = [];
  const sizes: number[] = [];
  node.children.forEach((child, i) => {
    const n = normalize(child);
    const share = own[i] ?? 0;
    if (n.type === 'split' && n.direction === node.direction) {
      n.children.forEach((c, j) => {
        children.push(c);
        sizes.push(share * (n.sizes[j] ?? 0));
      });
    } else {
      children.push(n);
      sizes.push(share);
    }
  });
  if (children.length === 1 && children[0]) return children[0];
  return {
    type: 'split',
    direction: node.direction,
    children,
    sizes: fixSizes(sizes, sizes.length),
  };
}

/** A grid for `ids` (rows of columns, preferring wide layouts); `null` for no ids. */
export function gridLayout(ids: readonly string[]): PaneNode | null {
  if (ids.length === 0) return null;
  const cols = Math.ceil(Math.sqrt(ids.length));
  const rows: PaneNode[] = [];
  for (let i = 0; i < ids.length; i += cols) {
    const row = ids.slice(i, i + cols).map(leaf);
    rows.push({ type: 'split', direction: 'row', children: row, sizes: [] });
  }
  return normalize({ type: 'split', direction: 'column', children: rows, sizes: [] });
}

const axisOf = (side: Side): SplitDirection =>
  side === 'left' || side === 'right' ? 'row' : 'column';

/**
 * Puts `node` next to pane `target`, on `side`. Inside a split of the same direction it becomes
 * a sibling sharing the target's space; otherwise the target is split in two.
 */
export function insertAt(tree: PaneNode, target: string, side: Side, node: PaneNode): PaneNode {
  const direction = axisOf(side);
  const before = side === 'left' || side === 'top';
  const walk = (n: PaneNode): PaneNode => {
    if (n.type === 'leaf') {
      if (n.id !== target) return n;
      return { type: 'split', direction, children: before ? [node, n] : [n, node], sizes: [] };
    }
    if (n.direction === direction) {
      const i = n.children.findIndex((c) => c.type === 'leaf' && c.id === target);
      if (i >= 0) {
        const children = [...n.children];
        const sizes = fixSizes(n.sizes, n.children.length);
        const half = (sizes[i] ?? 0) / 2;
        sizes[i] = half;
        const at = before ? i : i + 1;
        children.splice(at, 0, node);
        sizes.splice(at, 0, half);
        return { ...n, children, sizes };
      }
    }
    return { ...n, children: n.children.map(walk) };
  };
  return normalize(walk(tree));
}

/** Removes pane `id`; its space goes to the neighbour before it (or after it). */
export function removeLeaf(tree: PaneNode, id: string): PaneNode | null {
  const walk = (n: PaneNode): PaneNode | null => {
    if (n.type === 'leaf') return n.id === id ? null : n;
    const sizes = fixSizes(n.sizes, n.children.length);
    const children: PaneNode[] = [];
    const kept: number[] = [];
    n.children.forEach((c, i) => {
      const next = walk(c);
      const share = sizes[i] ?? 0;
      if (next) {
        children.push(next);
        kept.push(share);
      } else if (kept.length > 0) {
        kept[kept.length - 1] = (kept[kept.length - 1] ?? 0) + share;
      } else {
        // The first child went: the next one that stays takes its space.
        sizes[i + 1] = (sizes[i + 1] ?? 0) + share;
      }
    });
    if (children.length === 0) return null;
    return { ...n, children, sizes: kept };
  };
  const out = walk(tree);
  return out ? normalize(out) : null;
}

/** Puts `node` where pane `id` is. */
export function replaceLeaf(tree: PaneNode, id: string, node: PaneNode): PaneNode {
  const walk = (n: PaneNode): PaneNode =>
    n.type === 'leaf' ? (n.id === id ? node : n) : { ...n, children: n.children.map(walk) };
  return normalize(walk(tree));
}

/** Exchanges the places of panes `a` and `b`. */
export function swapLeaves(tree: PaneNode, a: string, b: string): PaneNode {
  const walk = (n: PaneNode): PaneNode => {
    if (n.type === 'split') return { ...n, children: n.children.map(walk) };
    if (n.id === a) return leaf(b);
    if (n.id === b) return leaf(a);
    return n;
  };
  return walk(tree);
}

/** Moves pane `id` onto `zone` of pane `target` (the centre swaps the two). */
export function moveLeaf(tree: PaneNode, id: string, target: string, zone: DropZone): PaneNode {
  if (id === target || !contains(tree, id) || !contains(tree, target)) return tree;
  if (zone === 'center') return swapLeaves(tree, id, target);
  const without = removeLeaf(tree, id);
  return without ? insertAt(without, target, zone, leaf(id)) : tree;
}

/** The split at `path` (child indices from the root), if there is one. */
export function nodeAt(tree: PaneNode, path: readonly number[]): PaneNode | null {
  let n: PaneNode | undefined = tree;
  for (const i of path) {
    if (n?.type !== 'split') return null;
    n = n.children[i];
  }
  return n ?? null;
}

/** Replaces the sizes of the split at `path`. */
export function setSizes(tree: PaneNode, path: readonly number[], sizes: number[]): PaneNode {
  const walk = (n: PaneNode, depth: number): PaneNode => {
    if (n.type === 'leaf') return n;
    if (depth === path.length) return { ...n, sizes: fixSizes(sizes, n.children.length) };
    const at = path[depth];
    return { ...n, children: n.children.map((c, i) => (i === at ? walk(c, depth + 1) : c)) };
  };
  return walk(tree, 0);
}

/**
 * Moves the divider after child `index` by `delta` (a fraction of the split), keeping both
 * neighbours at least `min` large. Returns the sizes unchanged if they cannot move.
 */
export function moveDivider(
  sizes: readonly number[],
  index: number,
  delta: number,
  min = 0.05,
): number[] {
  const a = sizes[index];
  const b = sizes[index + 1];
  if (a === undefined || b === undefined) return [...sizes];
  const lo = Math.min(0, min - a);
  const hi = Math.max(0, b - min);
  const d = Math.max(lo, Math.min(hi, delta));
  const out = [...sizes];
  out[index] = a + d;
  out[index + 1] = b - d;
  return out;
}

/** Equal sizes in every split. */
export function equalize(tree: PaneNode): PaneNode {
  if (tree.type === 'leaf') return tree;
  const n = tree.children.length;
  return {
    ...tree,
    children: tree.children.map(equalize),
    sizes: Array.from({ length: n }, () => 1 / n),
  };
}

/** Child indices from the root down to pane `id`; `null` if it is not in the tree. */
function pathTo(tree: PaneNode, id: string): number[] | null {
  if (tree.type === 'leaf') return tree.id === id ? [] : null;
  for (let i = 0; i < tree.children.length; i++) {
    const child = tree.children[i];
    const rest = child ? pathTo(child, id) : null;
    if (rest) return [i, ...rest];
  }
  return null;
}

/**
 * Moves the nearest divider of pane `id` in `dir` by `amount` (a fraction of that split), as
 * tmux does: the pane grows towards a neighbour on that side, or shrinks from the other side.
 */
export function resizePane(
  tree: PaneNode,
  id: string,
  dir: Direction,
  amount: number,
  min = 0.05,
): PaneNode {
  const path = pathTo(tree, id);
  if (!path) return tree;
  const direction: SplitDirection = dir === 'left' || dir === 'right' ? 'row' : 'column';
  const forward = dir === 'right' || dir === 'down';
  for (let depth = path.length - 1; depth >= 0; depth--) {
    const splitPath = path.slice(0, depth);
    const split = nodeAt(tree, splitPath);
    if (split?.type !== 'split' || split.direction !== direction) continue;
    const i = path[depth] ?? 0;
    const last = split.children.length - 1;
    const divider = forward ? (i < last ? i : i - 1) : i > 0 ? i - 1 : i;
    const sizes = moveDivider(split.sizes, divider, forward ? amount : -amount, min);
    return setSizes(tree, splitPath, sizes);
  }
  return tree;
}

/** Where each pane is when the tree fills `rect`. */
export function layoutRects(tree: PaneNode, rect: Rect): Map<string, Rect> {
  const out = new Map<string, Rect>();
  const walk = (n: PaneNode, r: Rect) => {
    if (n.type === 'leaf') {
      out.set(n.id, r);
      return;
    }
    let offset = 0;
    n.children.forEach((c, i) => {
      const share = n.sizes[i] ?? 0;
      if (n.direction === 'row') {
        walk(c, { x: r.x + offset * r.width, y: r.y, width: share * r.width, height: r.height });
      } else {
        walk(c, { x: r.x, y: r.y + offset * r.height, width: r.width, height: share * r.height });
      }
      offset += share;
    });
  };
  walk(tree, rect);
  return out;
}

/**
 * The pane next to `id` in `dir`, by geometry: the closest one on that side that overlaps it
 * the most (ties: the one nearest the top / left).
 */
export function neighbour(tree: PaneNode, id: string, dir: Direction): string | null {
  const rects = layoutRects(tree, { x: 0, y: 0, width: 1, height: 1 });
  const from = rects.get(id);
  if (!from) return null;
  const eps = 1e-6;
  let best: { id: string; dist: number; overlap: number; pos: number } | null = null;
  for (const [other, r] of rects) {
    if (other === id) continue;
    let dist: number;
    let overlap: number;
    let pos: number;
    if (dir === 'left' || dir === 'right') {
      dist = dir === 'right' ? r.x - (from.x + from.width) : from.x - (r.x + r.width);
      overlap = Math.min(r.y + r.height, from.y + from.height) - Math.max(r.y, from.y);
      pos = r.y;
    } else {
      dist = dir === 'down' ? r.y - (from.y + from.height) : from.y - (r.y + r.height);
      overlap = Math.min(r.x + r.width, from.x + from.width) - Math.max(r.x, from.x);
      pos = r.x;
    }
    if (dist < -eps || overlap <= eps) continue;
    const better =
      !best ||
      dist < best.dist - eps ||
      (Math.abs(dist - best.dist) <= eps &&
        (overlap > best.overlap + eps ||
          (Math.abs(overlap - best.overlap) <= eps && pos < best.pos)));
    if (better) best = { id: other, dist, overlap, pos };
  }
  return best?.id ?? null;
}

/** The pane to focus after `id` closes: the nearest one of its sibling. */
export function focusAfterClose(tree: PaneNode, id: string): string | null {
  const path = pathTo(tree, id);
  if (!path || path.length === 0) return null;
  const parent = nodeAt(tree, path.slice(0, -1));
  if (parent?.type !== 'split') return null;
  const i = path[path.length - 1] ?? 0;
  const prev = parent.children[i - 1];
  if (prev) return leaves(prev).at(-1) ?? null;
  const next = parent.children[i + 1];
  return next ? (leaves(next)[0] ?? null) : null;
}

/**
 * Which drop zone of `rect` the point is in: the middle half (in both directions) is the
 * centre, the rest belongs to the nearest edge.
 */
export function dropZoneAt(rect: Rect, x: number, y: number): DropZone {
  const nx = rect.width > 0 ? (x - rect.x) / rect.width : 0.5;
  const ny = rect.height > 0 ? (y - rect.y) / rect.height : 0.5;
  if (nx >= 0.25 && nx <= 0.75 && ny >= 0.25 && ny <= 0.75) return 'center';
  const edges: [DropZone, number][] = [
    ['left', nx],
    ['right', 1 - nx],
    ['top', ny],
    ['bottom', 1 - ny],
  ];
  edges.sort((a, b) => a[1] - b[1]);
  return edges[0]?.[0] ?? 'center';
}

/** The part of `rect` that a drop on `zone` would fill (shown while dragging). */
export function dropPreview(rect: Rect, zone: DropZone): Rect {
  const { x, y, width, height } = rect;
  switch (zone) {
    case 'left':
      return { x, y, width: width / 2, height };
    case 'right':
      return { x: x + width / 2, y, width: width / 2, height };
    case 'top':
      return { x, y, width, height: height / 2 };
    case 'bottom':
      return { x, y: y + height / 2, width, height: height / 2 };
    case 'center':
      return rect;
  }
}

/** The saved form of `tree`; leaves become indices into `order`, unknown ones are left out. */
export function serializeLayout(tree: PaneNode, order: readonly string[]): SavedLayout | null {
  const walk = (n: PaneNode): SavedLayout | null => {
    if (n.type === 'leaf') {
      const pane = order.indexOf(n.id);
      return pane < 0 ? null : { type: 'leaf', pane };
    }
    const children: SavedLayout[] = [];
    const sizes: number[] = [];
    n.children.forEach((c, i) => {
      const s = walk(c);
      if (s) {
        children.push(s);
        sizes.push(n.sizes[i] ?? 0);
      }
    });
    if (children.length === 0) return null;
    if (children.length === 1) return children[0] ?? null;
    return {
      type: 'split',
      direction: n.direction,
      children,
      sizes: fixSizes(sizes, sizes.length),
    };
  };
  return walk(tree);
}

/**
 * The tree for a saved layout, with leaf `i` becoming `ids[i]`. Anything malformed falls back
 * to a grid, and panes the layout does not mention are added on the right.
 */
export function deserializeLayout(saved: unknown, ids: readonly string[]): PaneNode | null {
  const used = new Set<number>();
  const walk = (s: unknown): PaneNode | null => {
    if (typeof s !== 'object' || s === null) return null;
    const o = s as Record<string, unknown>;
    if (o.type === 'leaf') {
      const i = o.pane;
      if (typeof i !== 'number' || !Number.isInteger(i) || used.has(i)) return null;
      const id = ids[i];
      if (id === undefined) return null;
      used.add(i);
      return leaf(id);
    }
    if (o.type !== 'split' || (o.direction !== 'row' && o.direction !== 'column')) return null;
    if (!Array.isArray(o.children) || o.children.length === 0) return null;
    const children: PaneNode[] = [];
    for (const c of o.children as unknown[]) {
      const n = walk(c);
      if (!n) return null;
      children.push(n);
    }
    const raw = Array.isArray(o.sizes) ? (o.sizes as unknown[]) : [];
    const sizes = raw.map((x) => (typeof x === 'number' ? x : Number.NaN));
    return { type: 'split', direction: o.direction, children, sizes };
  };
  const tree = walk(saved);
  if (!tree) return gridLayout(ids);
  const rest = ids.filter((_, i) => !used.has(i)).map(leaf);
  if (rest.length === 0) return normalize(tree);
  return normalize({ type: 'split', direction: 'row', children: [tree, ...rest], sizes: [] });
}

/**
 * Where a pane stood in its split, to put it back there once it has closed (see
 * `reinsertLeaf`): next to its sibling, the part of the split beside it that took its room.
 */
export interface PaneSpot {
  /** The panes of its sibling. */
  sibling: string[];
  /** Whether it came before (left of or above) its sibling. */
  before: boolean;
  direction: SplitDirection;
  /** Its share of the room that it and its sibling had together. */
  share: number;
}

/** Where pane `id` stands in `tree` (`null` if it is not in a split there). */
export function spotOf(tree: PaneNode, id: string): PaneSpot | null {
  const path = pathTo(tree, id);
  if (!path || path.length === 0) return null;
  const parent = nodeAt(tree, path.slice(0, -1));
  if (parent?.type !== 'split') return null;
  const i = path[path.length - 1] ?? 0;
  // As `removeLeaf` hands its room on: to the child before it, else the one after it.
  const j = i > 0 ? i - 1 : i + 1;
  const sibling = parent.children[j];
  if (!sibling) return null;
  const sizes = fixSizes(parent.sizes, parent.children.length);
  const own = sizes[i] ?? 0;
  const total = own + (sizes[j] ?? 0);
  return {
    sibling: leaves(sibling),
    before: j > i,
    direction: parent.direction,
    share: total > 0 ? own / total : 0.5,
  };
}

/**
 * Puts pane `id` back where it stood (`spot`, see `spotOf`): beside the part of the tree its
 * sibling's panes make up, with the share of their room it had. Right after it closed this is
 * the tree from before; when the split changed since, it goes next to the sibling panes still
 * there, or beside the whole tree when none is.
 */
export function reinsertLeaf(tree: PaneNode, id: string, spot: PaneSpot): PaneNode {
  const share = Math.min(0.95, Math.max(0.05, Number.isFinite(spot.share) ? spot.share : 0.5));
  const wrap = (group: PaneNode): PaneNode => ({
    type: 'split',
    direction: spot.direction,
    children: spot.before ? [leaf(id), group] : [group, leaf(id)],
    sizes: spot.before ? [share, 1 - share] : [1 - share, share],
  });
  const all = leaves(tree);
  const present = new Set(spot.sibling.filter((p) => p !== id && all.includes(p)));
  if (present.size === 0) return normalize(wrap(tree));
  const exactly = (ids: string[]) =>
    ids.length === present.size && ids.every((p) => present.has(p));
  const inside = (ids: string[]) => ids.every((p) => present.has(p));

  // The sibling as a node of the tree, or as a run of a split's children (merged into a split
  // of the same direction when the pane closed).
  const state = { found: false };
  const walk = (n: PaneNode): PaneNode => {
    if (state.found) return n;
    if (exactly(leaves(n))) {
      state.found = true;
      return wrap(n);
    }
    if (n.type === 'leaf') return n;
    const sizes = fixSizes(n.sizes, n.children.length);
    for (let start = 0; start < n.children.length; start++) {
      const run: string[] = [];
      for (let end = start; end < n.children.length; end++) {
        const ids = leaves(n.children[end] ?? leaf(''));
        if (!inside(ids)) break;
        run.push(...ids);
        if (end > start && exactly(run)) {
          state.found = true;
          const group: PaneNode = {
            type: 'split',
            direction: n.direction,
            children: n.children.slice(start, end + 1),
            sizes: sizes.slice(start, end + 1),
          };
          const groupShare = sizes.slice(start, end + 1).reduce((a, b) => a + b, 0);
          return {
            ...n,
            children: [...n.children.slice(0, start), wrap(group), ...n.children.slice(end + 1)],
            sizes: [...sizes.slice(0, start), groupShare, ...sizes.slice(end + 1)],
          };
        }
      }
    }
    return { ...n, children: n.children.map(walk) };
  };
  const out = walk(tree);
  if (state.found) return normalize(out);

  // The sibling's panes are no longer together: next to the nearest of them.
  const ordered = all.filter((p) => present.has(p));
  const anchor = (spot.before ? ordered[0] : ordered[ordered.length - 1]) ?? '';
  const near = (n: PaneNode): PaneNode =>
    n.type === 'leaf' ? (n.id === anchor ? wrap(n) : n) : { ...n, children: n.children.map(near) };
  return normalize(near(tree));
}

/** `tree` with its panes renamed by `ids` (panes it does not name are left out). */
export function renameLeaves(tree: PaneNode, ids: ReadonlyMap<string, string>): PaneNode | null {
  const walk = (n: PaneNode): PaneNode | null => {
    if (n.type === 'leaf') {
      const to = ids.get(n.id);
      return to ? leaf(to) : null;
    }
    const children: PaneNode[] = [];
    const sizes: number[] = [];
    const own = fixSizes(n.sizes, n.children.length);
    n.children.forEach((c, i) => {
      const next = walk(c);
      if (next) {
        children.push(next);
        sizes.push(own[i] ?? 0);
      }
    });
    if (children.length === 0) return null;
    return { ...n, children, sizes };
  };
  const out = walk(tree);
  return out ? normalize(out) : null;
}
