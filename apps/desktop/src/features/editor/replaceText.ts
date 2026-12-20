// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Replacing the matches of a regular expression in a document's text ("Replace in files"):
 * matched in the whole text (so lookbehind and lookahead see what is around a match), with
 * `$1`, `$<name>`, `$&`… in the replacement expanded as JavaScript's `String.replace` does.
 */

/** A replacement of the text from one position to another (1-based, as in Monaco's ranges). */
export interface TextEdit {
  range: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number };
  text: string;
}

/**
 * `replacement` for match `m` of a regular expression in `input`, its patterns expanded as
 * `String.prototype.replace` does: `$$`, `$&`, `` $` ``, `$'`, `$1`…`$99` and `$<name>`.
 */
export function expandReplacement(replacement: string, m: RegExpExecArray, input: string): string {
  const groups = m.length - 1;
  return replacement.replace(
    /\$(?:([$&`'])|<([^>]*)>|(\d\d?))/g,
    (whole, sign: string | undefined, name: string | undefined, digits: string | undefined) => {
      if (sign === '$') return '$';
      if (sign === '&') return m[0];
      if (sign === '`') return input.slice(0, m.index);
      if (sign === "'") return input.slice(m.index + m[0].length);
      if (name !== undefined) return m.groups ? (m.groups[name] ?? '') : whole;
      if (digits === undefined) return whole;
      // Two digits name a group if there are that many; otherwise the first one does.
      const two = Number(digits);
      if (digits.length === 2 && two >= 1 && two <= groups) return m[two] ?? '';
      const one = Number(digits[0]);
      if (one >= 1 && one <= groups) return (m[one] ?? '') + digits.slice(1);
      return whole;
    },
  );
}

/**
 * The edits that replace every match of `re` in the text of `lines` with `replacement`
 * (expanded for each match when `expand`). `^` and `$` match at the lines' starts and ends, as
 * in the search that found them.
 */
export function replacementEdits(
  lines: readonly string[],
  re: RegExp,
  replacement: string,
  expand: boolean,
): TextEdit[] {
  const text = lines.join('\n');
  const starts: number[] = [];
  let at = 0;
  for (const line of lines) {
    starts.push(at);
    at += line.length + 1;
  }
  const position = (offset: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((starts[mid] ?? 0) <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, column: offset - (starts[lo] ?? 0) + 1 };
  };
  const flags = ['g', 'm'].reduce((f, x) => (f.includes(x) ? f : f + x), re.flags);
  const all = new RegExp(re.source, flags);
  const edits: TextEdit[] = [];
  for (let m = all.exec(text); m; m = all.exec(text)) {
    const from = position(m.index);
    const to = position(m.index + m[0].length);
    edits.push({
      range: {
        startLineNumber: from.line,
        startColumn: from.column,
        endLineNumber: to.line,
        endColumn: to.column,
      },
      text: expand ? expandReplacement(replacement, m, text) : replacement,
    });
    // An empty match: go on after it.
    if (m[0] === '') all.lastIndex++;
  }
  return edits;
}
