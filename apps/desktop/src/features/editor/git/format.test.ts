// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { blameLabel, mapLine, relativeTime, shortHash } from './format';
import { diffLines, splitLines } from './lineDiff';

const NOW = Date.UTC(2026, 11, 2, 12, 0, 0);
const sec = NOW / 1000;

describe('relativeTime', () => {
  it('picks the largest unit', () => {
    expect(relativeTime(sec - 30, NOW, 'en')).toBe('this minute');
    expect(relativeTime(sec - 5 * 60, NOW, 'en')).toBe('5 minutes ago');
    expect(relativeTime(sec - 3 * 3600, NOW, 'en')).toBe('3 hours ago');
    expect(relativeTime(sec - 86_400, NOW, 'en')).toBe('yesterday');
    expect(relativeTime(sec - 3 * 86_400, NOW, 'en')).toBe('3 days ago');
    expect(relativeTime(sec - 15 * 86_400, NOW, 'en')).toBe('2 weeks ago');
    expect(relativeTime(sec - 70 * 86_400, NOW, 'en')).toBe('2 months ago');
    expect(relativeTime(sec - 800 * 86_400, NOW, 'en')).toBe('2 years ago');
    expect(relativeTime(sec - 3 * 86_400, NOW, 'de')).toBe('vor 3 Tagen');
  });

  it('treats times in the future as now', () => {
    expect(relativeTime(sec + 500, NOW, 'en')).toBe('this minute');
  });
});

describe('blameLabel', () => {
  it('shows author, age and summary', () => {
    const b = { author: 'Ada', time: sec - 2 * 86_400, summary: 'Fix it', uncommitted: false };
    expect(blameLabel(b, NOW, 'en', 'You')).toBe('Ada, 2 days ago • Fix it');
    expect(blameLabel({ ...b, uncommitted: true }, NOW, 'en', 'You')).toBe('You');
    const long = blameLabel({ ...b, summary: 'x'.repeat(100) }, NOW, 'en', 'You');
    expect(long.endsWith('x…')).toBe(true);
    expect(long.length).toBeLessThan(100);
  });
});

describe('shortHash', () => {
  it('abbreviates', () => {
    expect(shortHash('3f2c1ab9e0d1')).toBe('3f2c1ab');
  });
});

describe('mapLine', () => {
  const saved = splitLines('a\nb\nc\nd\ne');

  it('maps lines of an unchanged text to themselves', () => {
    expect(mapLine(diffLines(saved, saved), 3)).toBe(3);
  });

  it('follows inserted and deleted lines', () => {
    // Two lines inserted after `a`, `d` deleted.
    const edited = splitLines('a\nnew1\nnew2\nb\nc\ne');
    const changes = diffLines(saved, edited);
    expect(mapLine(changes, 0)).toBe(0);
    expect(mapLine(changes, 1)).toBeNull();
    expect(mapLine(changes, 2)).toBeNull();
    expect(mapLine(changes, 3)).toBe(1);
    expect(mapLine(changes, 4)).toBe(2);
    expect(mapLine(changes, 5)).toBe(4);
  });

  it('has nothing for a changed line', () => {
    const edited = splitLines('a\nB\nc\nd\ne');
    const changes = diffLines(saved, edited);
    expect(mapLine(changes, 1)).toBeNull();
    expect(mapLine(changes, 2)).toBe(2);
  });
});
