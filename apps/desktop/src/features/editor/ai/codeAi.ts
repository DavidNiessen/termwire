// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Pure helpers of the editor's local AI: what is sent to the model (the selection and a
 * bounded part of the code around it), how a proposal fits the selection it replaces, the
 * line diff shown while reviewing it, the instruction for "Fix with AI" and whether the
 * feature can be used at all.
 */
import type { AiStatus } from '@/lib/ipc';

/** The largest selection the model takes (the core refuses larger ones; mirrors local-ai). */
export const MAX_SELECTION_CHARS = 4000;
/** Code before the selection sent along (the core trims it further, at line boundaries). */
export const CONTEXT_BEFORE_CHARS = 3000;
/** Code after the selection sent along. */
export const CONTEXT_AFTER_CHARS = 1500;

/** Whether this build has the local AI at all: without it every AI entry is hidden. */
export function aiCompiledOut(status: AiStatus | null | undefined): boolean {
  return status?.state === 'error' && /compiled without local AI/i.test(status.error ?? '');
}

/** What an AI entry does when chosen, from the model's status and the AI switch. */
export type AiReadiness =
  /** Not in this build: the entries are hidden. */
  | 'unavailable'
  /** The model is not downloaded: offer to set it up. */
  | 'setup'
  /** The feature is off in Settings → Local AI. */
  | 'disabled'
  /** The model is still downloading. */
  | 'downloading'
  /** The model failed to download or load. */
  | 'error'
  | 'ready';

export function aiReadiness(status: AiStatus | null | undefined, enabled: boolean): AiReadiness {
  if (!status || aiCompiledOut(status)) return 'unavailable';
  switch (status.state) {
    case 'notInstalled':
      return 'setup';
    case 'downloading':
      return enabled ? 'downloading' : 'disabled';
    case 'error':
      return enabled ? 'error' : 'disabled';
    default:
      return enabled ? 'ready' : 'disabled';
  }
}

/** The last `max` characters of `text` (the part nearest the cursor). */
export function tailChars(text: string, max: number): string {
  return text.length <= max ? text : text.slice(text.length - max);
}

/** The first `max` characters of `text`. */
export function headChars(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max);
}

/**
 * The replacement as it goes into the document. The model's answer has no trailing line
 * break; a selection of whole lines (ending in a line break) keeps its own, and an insertion
 * on an empty line needs none.
 */
export function fitReplacement(original: string, code: string): string {
  const eol = /\r?\n$/.exec(original)?.[0];
  if (eol && !code.endsWith('\n')) return code + eol;
  return code;
}

/** Lines of `text` (`\r\n` and `\n`); no extra empty line for a trailing line break. */
export function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Which lines a proposal removes (of the original) and adds (of the proposal). */
export interface LineDiff {
  removed: Set<number>;
  added: Set<number>;
}

/** Above this many line pairs the diff marks everything changed instead of aligning lines. */
const MAX_DIFF_CELLS = 250_000;

/** A line diff by longest common subsequence (indexes are 0-based). */
export function lineDiff(original: string[], proposed: string[]): LineDiff {
  const n = original.length;
  const m = proposed.length;
  const removed = new Set<number>();
  const added = new Set<number>();
  if (n * m > MAX_DIFF_CELLS) {
    for (let i = 0; i < n; i++) removed.add(i);
    for (let j = 0; j < m; j++) added.add(j);
    return { removed, added };
  }
  // lcs(i, j): longest common subsequence of original[i..] and proposed[j..].
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  const lcs = (i: number, j: number) => table[i * width + j] ?? 0;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] =
        original[i] === proposed[j]
          ? lcs(i + 1, j + 1) + 1
          : Math.max(lcs(i + 1, j), lcs(i, j + 1));
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (original[i] === proposed[j]) {
      i++;
      j++;
    } else if (lcs(i + 1, j) >= lcs(i, j + 1)) {
      removed.add(i++);
    } else {
      added.add(j++);
    }
  }
  while (i < n) removed.add(i++);
  while (j < m) added.add(j++);
  return { removed, added };
}

/** A diagnostic as "Fix with AI" sees it. */
export interface FixTarget {
  message: string;
  severity: 'error' | 'warning' | 'info' | 'hint';
  line: number;
  source?: string | null;
  code?: string | null;
}

/** The instruction for "Fix with AI": the problem, where it is and who reported it. */
export function fixInstruction(p: FixTarget): string {
  const by = [p.source, p.code].filter(Boolean).join(' ');
  const message = p.message.replace(/\s+/g, ' ').trim();
  return `Fix this ${p.severity} reported at line ${String(p.line)}${by ? ` by ${by}` : ''}: ${message}`;
}

/** The whole lines a diagnostic covers (1-based, inclusive), within the document. */
export function wholeLines(
  startLine: number,
  endLine: number,
  lineCount: number,
): { start: number; end: number } {
  const start = Math.min(Math.max(1, startLine), lineCount);
  const end = Math.min(Math.max(start, endLine), lineCount);
  return { start, end };
}
