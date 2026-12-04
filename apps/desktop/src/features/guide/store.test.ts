// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it } from 'vitest';

import {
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

  it('shows the tour for a new vault and only mentions it for one in use', () => {
    expect(firstRunAction({ seenVersion: 0 }, 0)).toBe('tour');
    expect(firstRunAction({ seenVersion: 0 }, 3)).toBe('mention');
    expect(firstRunAction({ seenVersion: GUIDE_VERSION }, 0)).toBe('none');
    expect(firstRunAction({ seenVersion: GUIDE_VERSION }, 3)).toBe('none');
  });
});
