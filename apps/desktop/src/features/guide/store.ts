// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The in-app guide: a short, plain-language tour of Termwire for people who are new to
 * terminals. It opens once after the first unlock (see `GuideHost`) and again from
 * Settings → Guide or the command palette.
 */
import { create } from 'zustand';

/** The chapters, in the order the tour shows them. */
export const GUIDE_CHAPTERS = [
  'welcome',
  'vault',
  'connect',
  'devices',
  'sync',
  'files',
  'background',
  'blocks',
  'quick',
  'shortcuts',
] as const;

export type GuideChapter = (typeof GUIDE_CHAPTERS)[number];

/**
 * The vault settings document that remembers the tour was seen. It is synced, so a device
 * paired later does not show it again.
 */
export const GUIDE_DOC = 'guide';

/**
 * Raise when the tour gains chapters worth seeing, and note them in `CHAPTER_SINCE`: people who
 * saw an earlier version are told about them once.
 */
export const GUIDE_VERSION = 2;

/** The `GUIDE_VERSION` that brought a chapter (1 where it is not listed). */
export const CHAPTER_SINCE: Partial<Record<GuideChapter, number>> = { quick: 2 };

export interface GuideSettings {
  /** The `GUIDE_VERSION` last shown (0: never). */
  seenVersion: number;
}

export const DEFAULT_GUIDE_SETTINGS: GuideSettings = { seenVersion: 0 };

interface GuideState {
  open: boolean;
  chapter: GuideChapter;
  /** Still deciding whether to show the tour after unlocking: other offers wait for it. */
  pending: boolean;
}

export const useGuide = create<GuideState>()(() => ({
  open: false,
  chapter: 'welcome',
  pending: true,
}));

/** Opens the guide at `chapter` (the first one by default). */
export function openGuide(chapter: GuideChapter = 'welcome'): void {
  useGuide.setState({ open: true, chapter });
}

export function closeGuide(): void {
  useGuide.setState({ open: false });
}

/**
 * The chapter `step` places before or after `chapter` among `chapters` (the ones this device
 * shows), if there is one.
 */
export function stepChapter(
  chapter: GuideChapter,
  step: 1 | -1,
  chapters: readonly GuideChapter[] = GUIDE_CHAPTERS,
): GuideChapter | null {
  const i = chapters.indexOf(chapter);
  if (i < 0) return null;
  return chapters[i + step] ?? null;
}

/** What to do about the guide after unlocking (see `firstRunAction`). */
export type FirstRunAction =
  | { kind: 'tour' }
  | { kind: 'mention' }
  | { kind: 'news'; chapter: GuideChapter }
  | { kind: 'none' };

/**
 * What to do about the guide after unlocking: open the tour for a new vault, mention it with a
 * toast for a vault that is already in use (an update brought the guide), point to a chapter
 * that is new since the version last seen (among `chapters`, the ones this device shows), or
 * nothing.
 */
export function firstRunAction(
  settings: GuideSettings,
  hostCount: number,
  chapters: readonly GuideChapter[] = GUIDE_CHAPTERS,
): FirstRunAction {
  const seen = settings.seenVersion;
  if (seen >= GUIDE_VERSION) return { kind: 'none' };
  if (seen === 0) return { kind: hostCount === 0 ? 'tour' : 'mention' };
  const chapter = chapters.find((c) => (CHAPTER_SINCE[c] ?? 1) > seen);
  return chapter ? { kind: 'news', chapter } : { kind: 'none' };
}
