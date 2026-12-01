// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Tools for command blocks kept in the block panel: a snapshot of a block (its output stays
 * when the scrollback moves on or is cleared), Markdown for sharing it, filtering its output
 * and comparing two outputs line by line.
 */

/** A command block as kept in the block panel. */
export interface PinnedBlock {
  id: number;
  command: string;
  output: string;
  exit: number | null;
  ms: number | null;
  cwd: string | null;
  finishedAt: number | null;
}

/** A Markdown code fence longer than any run of backticks in `text`. */
function fenceFor(text: string): string {
  let longest = 0;
  for (const m of text.matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
  return '`'.repeat(Math.max(3, longest + 1));
}

/** The block as Markdown: a `console` code block with the command and its output. */
export function blockMarkdown(b: Pick<PinnedBlock, 'command' | 'output' | 'exit'>): string {
  const body = b.output ? `$ ${b.command}\n${b.output.replace(/\n+$/, '')}` : `$ ${b.command}`;
  const fence = fenceFor(body);
  const status = b.exit !== null && b.exit !== 0 ? `\n\nExit status ${String(b.exit)}` : '';
  return `${fence}console\n${body}\n${fence}${status}\n`;
}

export interface FilteredLine {
  /** 1-based line number in the output. */
  n: number;
  text: string;
  /** Where the query matched in `text`. */
  match: [number, number] | null;
}

/**
 * The lines of `output` that match `query`: plain text ignoring case, or a regular expression
 * written as `/…/`. All lines without a query; none for an invalid expression.
 */
export function filterLines(output: string, query: string): FilteredLine[] {
  const lines = output.replace(/\n$/, '').split('\n');
  const q = query.trim();
  if (!q) return lines.map((text, i) => ({ n: i + 1, text, match: null }));
  let find: (s: string) => [number, number] | null;
  const re = /^\/(.+)\/$/.exec(q);
  if (re?.[1]) {
    let rx: RegExp;
    try {
      rx = new RegExp(re[1], 'i');
    } catch {
      return [];
    }
    find = (s) => {
      const m = rx.exec(s);
      return m && m[0].length > 0 ? [m.index, m.index + m[0].length] : null;
    };
  } else {
    const needle = q.toLowerCase();
    find = (s) => {
      const i = s.toLowerCase().indexOf(needle);
      return i >= 0 ? [i, i + needle.length] : null;
    };
  }
  const out: FilteredLine[] = [];
  lines.forEach((text, i) => {
    const match = find(text);
    if (match) out.push({ n: i + 1, text, match });
  });
  return out;
}

export interface DiffLine {
  kind: 'same' | 'added' | 'removed';
  text: string;
}

/** Above this many cells the middle is shown as removed and added instead of aligned. */
const MAX_DIFF_CELLS = 4_000_000;

/** A line diff from `before` to `after` (longest common subsequence). */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.replace(/\n$/, '').split('\n');
  const b = after.replace(/\n$/, '').split('\n');
  // Common start and end need no alignment.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const head: DiffLine[] = a.slice(0, start).map((text) => ({ kind: 'same', text }));
  const tail: DiffLine[] = a.slice(endA).map((text) => ({ kind: 'same', text }));
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const n = midA.length;
  const m = midB.length;
  if (n * m > MAX_DIFF_CELLS) {
    return [
      ...head,
      ...midA.map((text): DiffLine => ({ kind: 'removed', text })),
      ...midB.map((text): DiffLine => ({ kind: 'added', text })),
      ...tail,
    ];
  }
  // lcs[i][j]: length of the common subsequence of midA[i..] and midB[j..].
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    const row = lcs[i] as Uint32Array;
    const next = lcs[i + 1] as Uint32Array;
    for (let j = m - 1; j >= 0; j--) {
      row[j] =
        midA[i] === midB[j] ? (next[j + 1] ?? 0) + 1 : Math.max(next[j] ?? 0, row[j + 1] ?? 0);
    }
  }
  const mid: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (midA[i] === midB[j]) {
      mid.push({ kind: 'same', text: midA[i] ?? '' });
      i++;
      j++;
    } else if ((lcs[i + 1]?.[j] ?? 0) >= (lcs[i]?.[j + 1] ?? 0)) {
      mid.push({ kind: 'removed', text: midA[i] ?? '' });
      i++;
    } else {
      mid.push({ kind: 'added', text: midB[j] ?? '' });
      j++;
    }
  }
  while (i < n) mid.push({ kind: 'removed', text: midA[i++] ?? '' });
  while (j < m) mid.push({ kind: 'added', text: midB[j++] ?? '' });
  return [...head, ...mid, ...tail];
}

/** How many lines were added and removed. */
export function diffStats(d: DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of d) {
    if (l.kind === 'added') added++;
    else if (l.kind === 'removed') removed++;
  }
  return { added, removed };
}
