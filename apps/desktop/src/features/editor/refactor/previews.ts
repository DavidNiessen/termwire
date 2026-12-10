// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The line of each of many places in files (usages, declarations to choose from, a rename's
 * changes), for showing them in a list: a file open in the editor as it is now (its unsaved
 * changes too, and library sources), others read from disk in one call that reads only the
 * lines needed, many files at once — not every file whole, one after another.
 */
import { commands } from '@/lib/ipc';

import { localPathOf } from '../fileUri';
import type * as L from '../lsp/types';
import { monacoIfLoaded } from '../monaco/loader';
import { linePreview, type LinePreview } from './edits';

export interface Place {
  uri: string;
  range: L.Range;
}

/** Most files one read asks for (the core's limit). */
const FILES_PER_READ = 5_000;

/** The preview of `range` in `line`, the text of its line. */
export function previewInLine(line: string, range: L.Range): LinePreview {
  const end =
    range.end.line === range.start.line
      ? { line: 0, character: range.end.character }
      : { line: 0, character: line.length };
  const p = linePreview(line, [0], { start: { line: 0, character: range.start.character }, end });
  return { ...p, line: range.start.line + 1 };
}

/**
 * The text of the lines `wanted` (0-based) of each file (by URI): from its open model, else
 * from disk for files on this device. A line that cannot be had is missing from its map.
 */
export async function linesOf(
  wanted: Map<string, Set<number>>,
): Promise<Map<string, Map<number, string>>> {
  const out = new Map<string, Map<number, string>>();
  const m = monacoIfLoaded();
  const fromDisk: { uri: string; path: string; lines: number[] }[] = [];
  for (const [uri, lines] of wanted) {
    const parsed = m?.Uri.parse(uri);
    const model = parsed ? m?.editor.getModel(parsed) : null;
    if (model && !model.isDisposed()) {
      const got = new Map<number, string>();
      for (const n of lines)
        if (n >= 0 && n < model.getLineCount()) got.set(n, model.getLineContent(n + 1));
      out.set(uri, got);
    } else if (parsed?.scheme === 'file') {
      fromDisk.push({ uri, path: localPathOf(parsed), lines: [...lines] });
    }
  }
  for (let i = 0; i < fromDisk.length; i += FILES_PER_READ) {
    const chunk = fromDisk.slice(i, i + FILES_PER_READ);
    const read = await commands
      .fsReadLines(chunk.map(({ path, lines }) => ({ path, lines })))
      .catch(() => []);
    read.forEach((file, j) => {
      const asked = chunk[j];
      if (!asked || file.error) return;
      const got = new Map<number, string>();
      asked.lines.forEach((n, k) => {
        const text = file.lines[k];
        if (typeof text === 'string') got.set(n, text);
      });
      out.set(asked.uri, got);
    });
  }
  return out;
}

/** The previews of `places`, in their order (`null` where the line cannot be read). */
export async function previewPlaces(places: readonly Place[]): Promise<(LinePreview | null)[]> {
  const wanted = new Map<string, Set<number>>();
  for (const p of places) {
    const set = wanted.get(p.uri) ?? new Set<number>();
    set.add(p.range.start.line);
    wanted.set(p.uri, set);
  }
  const lines = await linesOf(wanted);
  return places.map((p) => {
    const line = lines.get(p.uri)?.get(p.range.start.line);
    return line === undefined ? null : previewInLine(line, p.range);
  });
}
