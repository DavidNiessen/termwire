// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { badgeText, blockText, formatDuration, unescapeCommand } from './blocks';
import { ago, mergeHistory, rankHistory, shortDir } from './historyRank';

describe('history popup', () => {
  const ran = (command: string, exit = 0, cwd = '/srv', at = 1000) => ({ command, exit, cwd, at });
  const all = mergeHistory(
    [ran('git status'), ran('make deploy', 2, '/srv/app'), ran('git status', 0, '/srv', 3000)],
    [
      { command: 'git push origin main', count: 30, lastUsed: 100 },
      { command: 'make deploy', count: 4, lastUsed: 900 },
      { command: 'ls', count: 9, lastUsed: 0 },
      { command: 'docker compose up -d', count: 2, lastUsed: 500 },
      { command: 'cd ..', count: 1, lastUsed: null },
    ],
  );

  it('lists the session first, newest first, then the stored history by last use', () => {
    expect(all.map((e) => e.command)).toEqual([
      'git status',
      'make deploy',
      'docker compose up -d',
      'git push origin main',
      // Without a time: after the others, most used first (as listed).
      'ls',
      'cd ..',
    ]);
    // The newest run of a command is the one kept.
    expect(all[0]).toMatchObject({ session: true, at: 3000, exit: 0 });
    expect(all[1]).toMatchObject({ session: true, exit: 2, cwd: '/srv/app' });
    expect(all[2]).toMatchObject({ session: false, at: 500_000, count: 2 });
    expect(all[4]?.at).toBeNull();
  });

  it('leaves out empty commands and removed ones until they run again', () => {
    const removed = new Map([
      ['rm -rf build', 2000],
      ['make', 2000],
      ['top', 2000],
    ]);
    const list = mergeHistory(
      [ran('  '), ran('ls -la'), ran('make', 0, '/srv', 1500), ran('top', 0, '/srv', 2500)],
      [
        { command: 'ls -la', count: 2 },
        { command: 'rm -rf build', count: 1, lastUsed: 1 },
        { command: 'make', count: 3, lastUsed: 1 },
      ],
      removed,
    );
    expect(list.map((e) => e.command)).toEqual(['top', 'ls -la']);
  });

  it('filters prefix, substring, words and fuzzy matches, the most recent first in each', () => {
    expect(rankHistory(all, 'git').map((e) => e.command)).toEqual([
      'git status',
      'git push origin main',
    ]);
    expect(rankHistory(all, 'up -d')[0]?.command).toBe('docker compose up -d');
    expect(rankHistory(all, 'origin push')[0]?.command).toBe('git push origin main');
    expect(rankHistory(all, 'dcu')[0]?.command).toBe('docker compose up -d');
    expect(rankHistory(all, 'd').map((e) => e.command)).toEqual([
      'docker compose up -d',
      'make deploy',
      'cd ..',
    ]);
    expect(rankHistory(all, 'zzz')).toEqual([]);
    expect(rankHistory(all, '  ')).toBe(all);
  });

  it('says how long ago and names the directory', () => {
    expect(ago(0, 30_000)).toEqual({ value: 30, unit: 'second' });
    expect(ago(0, 5 * 60_000)).toEqual({ value: 5, unit: 'minute' });
    expect(ago(0, 3 * 3_600_000)).toEqual({ value: 3, unit: 'hour' });
    expect(ago(0, 2 * 86_400_000)).toEqual({ value: 2, unit: 'day' });
    expect(ago(0, 15 * 86_400_000)).toEqual({ value: 2, unit: 'week' });
    expect(ago(0, 400 * 86_400_000)).toEqual({ value: 1, unit: 'year' });
    expect(shortDir('/srv/app/web/')).toBe('web');
    expect(shortDir('C:\\Users\\me\\proj')).toBe('proj');
    expect(shortDir('~')).toBe('~');
    expect(shortDir('/')).toBe('/');
  });
});

describe('blocks', () => {
  it('formats durations and badges', () => {
    expect(formatDuration(420)).toBe('420ms');
    expect(formatDuration(1234)).toBe('1.2s');
    expect(formatDuration(42_000)).toBe('42s');
    expect(formatDuration(184_000)).toBe('3m 04s');
    expect(formatDuration(3_720_000)).toBe('1h 02m');
    expect(badgeText(0, 1234)).toBe('✓ · 1.2s');
    expect(badgeText(127, null)).toBe('✗ 127');
  });

  it('decodes command lines reported by the shell', () => {
    expect(unescapeCommand('echo a\\x3bb\\\\c')).toBe('echo a;b\\c');
    expect(blockText('ls', 'a\nb')).toBe('$ ls\na\nb');
  });
});
