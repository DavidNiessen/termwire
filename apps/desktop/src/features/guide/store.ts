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
  'shortcuts',
] as const;

export type GuideChapter = (typeof GUIDE_CHAPTERS)[number];

/**
 * The vault settings document that remembers the tour was seen. It is synced, so a device
 * paired later does not show it again.
 */
export const GUIDE_DOC = 'guide';

/** Raise to show the tour once more to everyone (when it gains chapters worth seeing). */
export const GUIDE_VERSION = 1;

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

/** The chapter `step` places before or after `chapter`, if there is one. */
export function stepChapter(chapter: GuideChapter, step: 1 | -1): GuideChapter | null {
  return GUIDE_CHAPTERS[GUIDE_CHAPTERS.indexOf(chapter) + step] ?? null;
}

/**
 * What to do about the tour after unlocking: open it for a new vault, mention it with a toast
 * for a vault that is already in use (an update brought the guide), or nothing once seen.
 */
export function firstRunAction(
  settings: GuideSettings,
  hostCount: number,
): 'tour' | 'mention' | 'none' {
  if (settings.seenVersion >= GUIDE_VERSION) return 'none';
  return hostCount === 0 ? 'tour' : 'mention';
}
