// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Fuzzy matching of file paths for "Go to file": the query's characters must appear in order;
 * matches in the file name, at word starts and in runs score higher.
 */

export interface FuzzyMatch {
  score: number;
  /** Indexes of the matched characters in the candidate. */
  positions: number[];
}

const SEPARATORS = new Set(['/', '\\', '-', '_', '.', ' ']);

/** Scores `candidate` for `query` (spaces in the query are ignored); `null` if it does not match. */
export function fuzzyMatch(query: string, candidate: string): FuzzyMatch | null {
  const q = query.replace(/\s+/g, '').toLowerCase();
  if (q === '') return { score: 0, positions: [] };
  const c = candidate.toLowerCase();
  const nameStart = Math.max(candidate.lastIndexOf('/'), candidate.lastIndexOf('\\')) + 1;
  const positions: number[] = [];
  let score = 0;
  let ci = 0;
  let prev = -2;
  for (const ch of q) {
    let found = -1;
    // Prefer a later occurrence that starts a word or continues a run.
    for (let i = ci; i < c.length; i++) {
      if (c[i] !== ch) continue;
      if (found < 0) found = i;
      const boundary = i === 0 || SEPARATORS.has(c[i - 1] ?? '') || i === nameStart;
      if (i === prev + 1 || boundary) {
        found = i;
        break;
      }
    }
    if (found < 0) return null;
    const boundary = found === 0 || SEPARATORS.has(c[found - 1] ?? '') || found === nameStart;
    let s = 1;
    if (found === prev + 1) s += 4;
    if (boundary) s += 3;
    if (found >= nameStart) s += 2;
    if (candidate[found] !== c[found] && candidate[found] === query[positions.length]) s += 1;
    score += s;
    positions.push(found);
    prev = found;
    ci = found + 1;
  }
  // Shorter paths and exact name matches first.
  const name = c.slice(nameStart);
  if (name === q) score += 20;
  else if (name.startsWith(q)) score += 10;
  score -= candidate.length * 0.01;
  return { score, positions };
}

/** The best `limit` matches of `items` (by `key`), best first. */
export function fuzzyFilter<T>(
  query: string,
  items: T[],
  key: (item: T) => string,
  limit = 100,
): { item: T; match: FuzzyMatch }[] {
  const out: { item: T; match: FuzzyMatch }[] = [];
  for (const item of items) {
    const match = fuzzyMatch(query, key(item));
    if (match) out.push({ item, match });
  }
  out.sort((a, b) => b.match.score - a.match.score);
  return out.slice(0, limit);
}

/** Splits `query` into a path and an optional `:line[:column]` suffix. */
export function parseLineSuffix(query: string): { path: string; line?: number; column?: number } {
  const m = /^(.*?):(\d+)(?::(\d+))?$/.exec(query.trim());
  if (!m?.[1]) return { path: query.trim() };
  return {
    path: m[1],
    line: Number(m[2]),
    ...(m[3] ? { column: Number(m[3]) } : {}),
  };
}
