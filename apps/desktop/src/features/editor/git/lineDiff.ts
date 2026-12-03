// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A line diff (Myers' O((N+M)·D) algorithm, after trimming the common start and end) for the
 * editor's change markers in the gutter. Monaco's own diff is not exported.
 */

/** Lines `origStart..origEnd` of the original became `modStart..modEnd` (0-based, end exclusive). */
export interface LineChange {
  origStart: number;
  origEnd: number;
  modStart: number;
  modEnd: number;
}

/** Splits text into lines the way Monaco does (`\r\n`, `\r` or `\n`). */
export function splitLines(text: string): string[] {
  return text.split(/\r\n|\r|\n/);
}

/**
 * The changes that turn `a` into `b`, in order. Past `maxEdits` differing lines the middle is
 * reported as one change (a cheap answer for unrelated texts).
 */
export function diffLines(a: string[], b: string[], maxEdits = 2000): LineChange[] {
  // Compare numbers, not strings.
  const ids = new Map<string, number>();
  const intern = (s: string) => {
    let id = ids.get(s);
    if (id === undefined) {
      id = ids.size;
      ids.set(s, id);
    }
    return id;
  };
  const A = Int32Array.from(a, intern);
  const B = Int32Array.from(b, intern);
  let start = 0;
  while (start < A.length && start < B.length && A[start] === B[start]) start++;
  let endA = A.length;
  let endB = B.length;
  while (endA > start && endB > start && A[endA - 1] === B[endB - 1]) {
    endA--;
    endB--;
  }
  const n = endA - start;
  const m = endB - start;
  if (n === 0 && m === 0) return [];
  const whole = [{ origStart: start, origEnd: endA, modStart: start, modEnd: endB }];
  if (n === 0 || m === 0) return whole;

  const limit = Math.min(n + m, maxEdits);
  const off = limit + 1;
  const v = new Int32Array(2 * limit + 3);
  /** `v` after each round d, for k in -d..d (index k + d). */
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= limit && found < 0; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && (v[off + k - 1] ?? 0) < (v[off + k + 1] ?? 0))
          ? (v[off + k + 1] ?? 0)
          : (v[off + k - 1] ?? 0) + 1;
      let y = x - k;
      while (x < n && y < m && A[start + x] === B[start + y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
    trace.push(v.slice(off - d, off + d + 1));
  }
  if (found < 0) return whole;

  // Walk back from the end, collecting deleted (a) and inserted (b) lines.
  const edits: { a: number; b: number; del: boolean }[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const prev = trace[d - 1];
    if (!prev) break;
    const at = (k: number) => prev[k + d - 1] ?? 0;
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const pk = down ? k + 1 : k - 1;
    const px = at(pk);
    const py = px - pk;
    // Down: line `py` of b was inserted; right: line `px` of a was deleted.
    edits.push({ a: px, b: py, del: !down });
    x = px;
    y = py;
  }
  edits.reverse();

  const out: LineChange[] = [];
  for (const e of edits) {
    const last = out[out.length - 1];
    const a0 = start + e.a;
    const b0 = start + e.b;
    if (last?.origEnd === a0 && last.modEnd === b0) {
      if (e.del) last.origEnd++;
      else last.modEnd++;
    } else {
      out.push({
        origStart: a0,
        origEnd: a0 + (e.del ? 1 : 0),
        modStart: b0,
        modEnd: b0 + (e.del ? 0 : 1),
      });
    }
  }
  return out;
}

/** How a change shows in the gutter of the modified text (1-based lines). */
export interface GutterMark {
  kind: 'added' | 'modified' | 'deleted';
  /** First and last line; for `deleted`, the line the removed lines followed (0: the top). */
  start: number;
  end: number;
}

export function gutterMarks(changes: LineChange[]): GutterMark[] {
  return changes.map((c) => {
    if (c.origEnd === c.origStart)
      return { kind: 'added', start: c.modStart + 1, end: c.modEnd } satisfies GutterMark;
    if (c.modEnd === c.modStart)
      return { kind: 'deleted', start: c.modStart, end: c.modStart } satisfies GutterMark;
    return { kind: 'modified', start: c.modStart + 1, end: c.modEnd } satisfies GutterMark;
  });
}
