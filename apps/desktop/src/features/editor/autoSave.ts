// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Auto save, as in IntelliJ: files are saved when you stop typing for a moment, and when you
 * leave them (another file, pane, tab, the terminal, another app), before a file or task runs,
 * before git writes and before the vault locks or the window closes. These are the decisions;
 * `documents.ts` does the saving.
 *
 * Never auto saved: new files (no path yet), read-only files and viewers that are not text
 * (hex, images), files that changed on disk (the conflict notice decides), deleted files, and
 * files whose last save failed (one error, then they wait for an explicit save). Auto saves
 * never format (that would move code under the cursor); leaving a file still trims trailing
 * whitespace and ends it with a newline (if those are on), except on the cursor's line.
 */
import { isTextual } from './fileTypes';
import type { AutoSave } from './settings';
import type { EditorDoc } from './store';

/** What started an auto save: a pause in typing, or leaving the file. */
export type AutoSaveTrigger = 'idle' | 'focus';

/** The shortest pause before saving (milliseconds). */
export const MIN_IDLE_MS = 200;
/** Files on servers wait at least this long, so that typing does not send a write per pause. */
export const REMOTE_IDLE_MS = 3000;

/** Whether auto save mode `mode` saves on `trigger`. */
export function savesOn(mode: AutoSave, trigger: AutoSaveTrigger): boolean {
  if (mode === 'off') return false;
  return trigger === 'focus' || mode === 'afterDelay';
}

/** How long after the last change a document is saved (`delay` from the settings). */
export function idleDelay(delay: number, remote: boolean): number {
  const ms = Number.isFinite(delay) ? Math.max(MIN_IDLE_MS, delay) : MIN_IDLE_MS;
  return remote ? Math.max(REMOTE_IDLE_MS, ms) : ms;
}

/** Why a document is not auto saved now (`null`: it is). */
export type AutoSaveSkip =
  | 'clean'
  | 'untitled'
  | 'notReady'
  | 'saving'
  | 'readOnly'
  | 'notText'
  | 'changedOnDisk'
  | 'deleted'
  | 'paused';

/** What `documents.ts` knows about a document beyond its state. */
export interface AutoSaveFacts {
  /** It has a Monaco model (its text is loaded). */
  hasModel: boolean;
  /** It is saved from binary content (the image editor), not from text. */
  binaryEditor: boolean;
  /** Its last auto save failed, or it needs `sudo`: it waits for an explicit save. */
  paused: boolean;
}

/** Whether document `doc` may be auto saved now; the reason when it may not. */
export function autoSaveSkip(doc: EditorDoc, facts: AutoSaveFacts): AutoSaveSkip | null {
  if (!doc.dirty) return 'clean';
  if (!doc.ref) return 'untitled';
  if (doc.state !== 'ready' || !facts.hasModel) return 'notReady';
  if (doc.saving) return 'saving';
  if (doc.readOnly) return 'readOnly';
  if (facts.binaryEditor || doc.binary || doc.tooLarge || !isTextual(doc.viewer)) return 'notText';
  if (doc.changedOnDisk) return 'changedOnDisk';
  if (doc.deleted) return 'deleted';
  if (facts.paused) return 'paused';
  return null;
}

/** The clean-ups a save applies to the text before writing it. */
export interface SaveCleanups {
  format: boolean;
  trimWhitespace: boolean;
  finalNewline: boolean;
  /** Lines (1-based) left as they are: those with a cursor. */
  keepLines: ReadonlySet<number>;
}

/**
 * The clean-ups of a save: an explicit save applies the settings; leaving the file trims and
 * adds the final newline away from the cursor, without formatting; a pause in typing changes
 * nothing (the text is written as it is, so nothing moves while you type).
 */
export function cleanupsFor(
  trigger: AutoSaveTrigger | null,
  settings: { formatOnSave: boolean; trimTrailingWhitespace: boolean; insertFinalNewline: boolean },
  cursorLines: ReadonlySet<number>,
): SaveCleanups {
  if (trigger === 'idle')
    return { format: false, trimWhitespace: false, finalNewline: false, keepLines: new Set() };
  return {
    format: trigger === null && settings.formatOnSave,
    trimWhitespace: settings.trimTrailingWhitespace,
    finalNewline: settings.insertFinalNewline,
    keepLines: trigger === null ? new Set() : cursorLines,
  };
}
