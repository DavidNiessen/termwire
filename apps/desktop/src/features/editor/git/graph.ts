// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The lanes of the commit graph. Commits come newest first in topological order (children
 * before their parents). Each lane waits for a commit: the commit a row's lane leads to is its
 * first parent, and a merge opens (or joins) a lane for each other parent. Lanes keep their
 * place while they run, so lines are straight; a freed place is reused by the next new lane.
 */

/** A commit as the graph needs it. */
export interface GraphCommit {
  commit: string;
  parents: string[];
}

/** A line of a row, in lane positions: from the top (`top`) or the dot (`dot`) to the bottom. */
export interface GraphLine {
  /** Where it starts: a lane at the top of the row, or the row's dot. */
  from: number;
  /** Where it ends: a lane at the dot's height (`toDot`) or at the bottom of the row. */
  to: number;
  /** The upper half (top → middle) or the lower half (middle → bottom). */
  half: 'upper' | 'lower';
  /** The lane whose colour it has. */
  lane: number;
}

/** One row of the graph. */
export interface GraphRow {
  /** The lane of the commit's dot. */
  lane: number;
  lines: GraphLine[];
  /** How many lanes the row uses (the widest of its top and bottom). */
  width: number;
}

/** The rows of the graph of `commits` (newest first, in topological order). */
export function layoutGraph(commits: GraphCommit[]): GraphRow[] {
  const lanes: (string | null)[] = [];
  const rows: GraphRow[] = [];
  const free = (except = -1) => {
    const i = lanes.findIndex((l, j) => l === null && j !== except);
    return i < 0 ? lanes.length : i;
  };
  for (const c of commits) {
    const before = lanes.slice();
    let lane = lanes.indexOf(c.commit);
    if (lane < 0) {
      // A branch's newest commit: nothing leads to it.
      lane = free();
      lanes[lane] = c.commit;
    }
    const lines: GraphLine[] = [];
    // Upper half: lanes that lead to this commit meet at its dot; the others pass by.
    before.forEach((waits, i) => {
      if (waits === null) return;
      if (waits === c.commit) lines.push({ from: i, to: lane, half: 'upper', lane: i });
      else lines.push({ from: i, to: i, half: 'upper', lane: i });
    });
    // The lanes that also waited for this commit end here.
    lanes.forEach((waits, i) => {
      if (waits === c.commit && i !== lane) lanes[i] = null;
    });
    const [first, ...others] = c.parents;
    lanes[lane] = first ?? null;
    const targets: number[] = first === undefined ? [] : [lane];
    for (const p of others) {
      let k = lanes.indexOf(p);
      if (k < 0) {
        k = free(lane);
        lanes[k] = p;
      }
      targets.push(k);
    }
    // Lower half: the dot to its parents' lanes; the lanes that passed by go on.
    for (const k of targets) lines.push({ from: lane, to: k, half: 'lower', lane: k });
    before.forEach((waits, i) => {
      if (waits === null || waits === c.commit || i === lane) return;
      if (lanes[i] === waits) lines.push({ from: i, to: i, half: 'lower', lane: i });
    });
    while (lanes.length > 0 && lanes[lanes.length - 1] === null) lanes.pop();
    rows.push({ lane, lines, width: Math.max(before.length, lanes.length, lane + 1) });
  }
  return rows;
}

/** A branch or tag as a row of the graph shows it. */
export interface ShownRef {
  name: string;
  kind: 'head' | 'branch' | 'remote' | 'tag';
  current: boolean;
  /** The remote branches of the same name at the same commit (`origin/main` for `main`). */
  remotes: string[];
}

const REF_ORDER = { head: 1, branch: 2, tag: 3, remote: 4 } as const;

/**
 * The refs of a commit as its row shows them, most telling first: the current branch, a
 * detached HEAD, branches, tags, remote branches. A branch takes in the remote branches of its
 * name at the same commit (it is in sync with them), as one badge.
 */
export function shownRefs(
  refs: readonly { name: string; kind: ShownRef['kind']; current: boolean }[],
): ShownRef[] {
  const branchOf = (remote: string) => remote.slice(remote.indexOf('/') + 1);
  const shown: ShownRef[] = refs.map((r) => ({ ...r, remotes: [] }));
  const branches = new Map(shown.filter((r) => r.kind === 'branch').map((r) => [r.name, r]));
  return shown
    .filter((r) => {
      const local = r.kind === 'remote' ? branches.get(branchOf(r.name)) : undefined;
      local?.remotes.push(r.name);
      return !local;
    })
    .sort((a, b) => (a.current ? 0 : REF_ORDER[a.kind]) - (b.current ? 0 : REF_ORDER[b.kind]));
}
