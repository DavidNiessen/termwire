// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it } from 'vitest';

import {
  CHAPTER_SINCE,
  GUIDE_CHAPTERS,
  GUIDE_VERSION,
  closeGuide,
  firstRunAction,
  openGuide,
  stepChapter,
  useGuide,
} from './store';

describe('guide store', () => {
  beforeEach(() => {
    useGuide.setState({ open: false, chapter: 'welcome', pending: true });
  });

  it('opens at the first chapter by default, or at the one asked for', () => {
    openGuide();
    expect(useGuide.getState()).toMatchObject({ open: true, chapter: 'welcome' });
    openGuide('sync');
    expect(useGuide.getState()).toMatchObject({ open: true, chapter: 'sync' });
    closeGuide();
    expect(useGuide.getState().open).toBe(false);
  });

  it('steps through the chapters and stops at both ends', () => {
    expect(stepChapter('welcome', -1)).toBeNull();
    expect(stepChapter('welcome', 1)).toBe('vault');
    expect(stepChapter('vault', -1)).toBe('welcome');
    const last = GUIDE_CHAPTERS[GUIDE_CHAPTERS.length - 1];
    expect(last).toBeDefined();
    if (last) expect(stepChapter(last, 1)).toBeNull();
  });

  it('steps through only the chapters this device shows', () => {
    const chapters = GUIDE_CHAPTERS.filter((c) => c !== 'quick');
    expect(stepChapter('blocks', 1, chapters)).toBe('shortcuts');
    expect(stepChapter('shortcuts', -1, chapters)).toBe('blocks');
    expect(stepChapter('blocks', 1)).toBe('quick');
    expect(stepChapter('quick', 1, chapters)).toBeNull();
  });

  it('shows the tour for a new vault and only mentions it for one in use', () => {
    expect(firstRunAction({ seenVersion: 0 }, 0)).toEqual({ kind: 'tour' });
    expect(firstRunAction({ seenVersion: 0 }, 3)).toEqual({ kind: 'mention' });
    expect(firstRunAction({ seenVersion: GUIDE_VERSION }, 0)).toEqual({ kind: 'none' });
    expect(firstRunAction({ seenVersion: GUIDE_VERSION }, 3)).toEqual({ kind: 'none' });
  });

  it('points people who saw an earlier guide to the chapters it gained', () => {
    expect(firstRunAction({ seenVersion: 1 }, 3)).toEqual({ kind: 'news', chapter: 'quick' });
    // Also without hosts: they took the tour before.
    expect(firstRunAction({ seenVersion: 1 }, 0)).toEqual({ kind: 'news', chapter: 'quick' });
    // Not where the chapter is not shown (phones).
    const elsewhere = GUIDE_CHAPTERS.filter((c) => c !== 'quick');
    expect(firstRunAction({ seenVersion: 1 }, 3, elsewhere)).toEqual({ kind: 'none' });
    expect(CHAPTER_SINCE.quick).toBe(GUIDE_VERSION);
  });
});
