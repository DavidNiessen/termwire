// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Workspace edits of language servers (a rename, a refactoring) as steps on files, in the order
 * they must happen: text edits of a file, and creating, renaming or deleting a file. And the
 * text work they need, without an editor: applying edits to a file's text, and the line of a
 * spot for a preview. Positions are LSP's: 0-based lines and UTF-16 characters.
 */
import type * as L from '../lsp/types';

export type FileStep =
  | { kind: 'edit'; uri: string; edits: L.TextEdit[] }
  | { kind: 'create'; uri: string; options?: L.FileOptions }
  | { kind: 'rename'; oldUri: string; newUri: string; options?: L.FileOptions }
  | {
      kind: 'delete';
      uri: string;
      options?: { recursive?: boolean; ignoreIfNotExists?: boolean };
    };

/**
 * The steps of workspace edit `w`: its document changes in order when it has them (they may
 * rename files between edits), otherwise its changes by file.
 */
export function fileSteps(w: L.WorkspaceEdit): FileStep[] {
  if (w.documentChanges) {
    return w.documentChanges.flatMap((c): FileStep[] => {
      if ('textDocument' in c)
        return c.edits.length > 0
          ? [{ kind: 'edit', uri: c.textDocument.uri, edits: c.edits }]
          : [];
      if (c.kind === 'rename')
        return [
          {
            kind: 'rename',
            oldUri: c.oldUri,
            newUri: c.newUri,
            ...(c.options ? { options: c.options } : {}),
          },
        ];
      return [{ ...c }];
    });
  }
  return Object.entries(w.changes ?? {})
    .filter(([, edits]) => edits.length > 0)
    .map(([uri, edits]) => ({ kind: 'edit' as const, uri, edits }));
}

/** Where each line of `text` starts (lines end at `\n`; a `\r` before it belongs to the line). */
export function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return starts;
}

/** The offset in `text` of LSP position `p` (clamped to its line and the text). */
export function offsetAt(text: string, starts: number[], p: L.Position): number {
  if (p.line >= starts.length) return text.length;
  const start = starts[p.line] ?? 0;
  const next = starts[p.line + 1];
  // The end of the line, before its line break.
  let end = next === undefined ? text.length : next - 1;
  if (end > start && text[end - 1] === '\r') end -= 1;
  return Math.min(start + Math.max(0, p.character), end);
}

/**
 * `text` with `edits` applied. Edits refer to the text before any of them (as LSP says) and
 * must not overlap; those at the same spot keep their order.
 */
export function applyTextEdits(text: string, edits: readonly L.TextEdit[]): string {
  const starts = lineStarts(text);
  const spans = edits
    .map((e, i) => ({
      from: offsetAt(text, starts, e.range.start),
      to: offsetAt(text, starts, e.range.end),
      text: e.newText,
      i,
    }))
    .sort((a, b) => a.from - b.from || a.to - b.to || a.i - b.i);
  let out = '';
  let at = 0;
  for (const s of spans) {
    if (s.from < at) throw new Error('overlapping edits');
    out += text.slice(at, s.from) + s.text;
    at = Math.max(at, s.to);
  }
  return out + text.slice(at);
}

/** A spot of a file as a line to show: the text before, at and after it (one line). */
export interface LinePreview {
  /** 1-based. */
  line: number;
  /** 1-based, in UTF-16 units as editors count. */
  column: number;
  before: string;
  match: string;
  after: string;
}

/** Longest part of a line shown before and after the spot. */
const CONTEXT = 120;

/**
 * The line of `range` in `text`, split at the range (a range over several lines ends at the
 * end of its first). Leading white space is left out.
 */
export function linePreview(text: string, starts: number[], range: L.Range): LinePreview {
  const lineStart = starts[range.start.line] ?? text.length;
  const lineEnd = offsetAt(text, starts, {
    line: range.start.line,
    character: Number.MAX_SAFE_INTEGER,
  });
  const from = offsetAt(text, starts, range.start);
  const to =
    range.end.line === range.start.line
      ? Math.max(from, offsetAt(text, starts, range.end))
      : lineEnd;
  const indent = /^\s*/.exec(text.slice(lineStart, from))?.[0].length ?? 0;
  let before = text.slice(lineStart + indent, from);
  let after = text.slice(to, lineEnd);
  if (before.length > CONTEXT) before = `…${before.slice(-CONTEXT)}`;
  if (after.length > CONTEXT) after = `${after.slice(0, CONTEXT)}…`;
  return {
    line: range.start.line + 1,
    column: range.start.character + 1,
    before,
    match: text.slice(from, to),
    after,
  };
}
