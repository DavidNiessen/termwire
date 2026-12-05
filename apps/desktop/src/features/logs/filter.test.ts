// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { LogInfo } from '@/lib/ipc';

import {
  NO_FILTERS,
  applyFilters,
  filtering,
  matchesText,
  sortLogs,
  sourceKey,
  sources,
} from './filter';

const NOW = new Date(2026, 11, 5, 15, 0).getTime();
const HOUR = 3_600_000;

function log(id: string, patch: Partial<LogInfo> = {}): LogInfo {
  return {
    id,
    kind: 'local',
    hostId: null,
    hostLabel: 'Windows PowerShell',
    startedAt: NOW - HOUR,
    endedAt: NOW - HOUR / 2,
    bytes: 100,
    bookmarked: false,
    comment: null,
    deviceName: 'DESKTOP',
    recording: false,
    ...patch,
  };
}

const LOGS = [
  log('ps-today', { bytes: 5_000 }),
  log('ssh-web', {
    kind: 'ssh',
    hostId: 'h1',
    hostLabel: 'web-1',
    startedAt: NOW - 26 * HOUR,
    bookmarked: true,
    comment: 'nginx upgrade',
  }),
  log('ssh-web-renamed', {
    kind: 'ssh',
    hostId: 'h1',
    hostLabel: 'web',
    startedAt: NOW - 2 * HOUR,
  }),
  log('serial', {
    kind: 'serial',
    hostLabel: '/dev/ttyUSB0',
    startedAt: NOW - 10 * 24 * HOUR,
    bytes: 90_000,
  }),
  log('old', {
    kind: null,
    hostLabel: 'zsh',
    deviceName: 'laptop',
    startedAt: NOW - 40 * 24 * HOUR,
  }),
];

const ids = (logs: LogInfo[]) => logs.map((l) => l.id);

describe('applyFilters', () => {
  it('keeps everything, in order, without filters', () => {
    expect(ids(applyFilters(LOGS, NO_FILTERS, NOW))).toEqual(ids(LOGS));
    expect(filtering(NO_FILTERS)).toBe(false);
  });

  it('filters by kind, with logs of before kinds as other', () => {
    expect(ids(applyFilters(LOGS, { ...NO_FILTERS, kind: 'ssh' }, NOW))).toEqual([
      'ssh-web',
      'ssh-web-renamed',
    ]);
    expect(ids(applyFilters(LOGS, { ...NO_FILTERS, kind: 'other' }, NOW))).toEqual(['old']);
  });

  it('counts a saved host as one source across renames', () => {
    const f = { ...NO_FILTERS, source: sourceKey(LOGS[1]!) };
    expect(ids(applyFilters(LOGS, f, NOW))).toEqual(['ssh-web', 'ssh-web-renamed']);
    expect(filtering(f)).toBe(true);
  });

  it('filters by device, time and bookmark', () => {
    expect(ids(applyFilters(LOGS, { ...NO_FILTERS, device: 'laptop' }, NOW))).toEqual(['old']);
    expect(ids(applyFilters(LOGS, { ...NO_FILTERS, time: 'today' }, NOW))).toEqual([
      'ps-today',
      'ssh-web-renamed',
    ]);
    expect(ids(applyFilters(LOGS, { ...NO_FILTERS, time: 'week' }, NOW))).toHaveLength(3);
    expect(ids(applyFilters(LOGS, { ...NO_FILTERS, time: 'month' }, NOW))).toHaveLength(4);
    expect(ids(applyFilters(LOGS, { ...NO_FILTERS, bookmarkedOnly: true }, NOW))).toEqual([
      'ssh-web',
    ]);
  });
});

describe('matchesText', () => {
  it('looks at the name, comment and device, ignoring case', () => {
    expect(matchesText(LOGS[1]!, 'NGINX')).toBe(true);
    expect(matchesText(LOGS[1]!, 'web')).toBe(true);
    expect(matchesText(LOGS[4]!, 'lapt')).toBe(true);
    expect(matchesText(LOGS[0]!, 'nginx')).toBe(false);
    expect(matchesText(LOGS[0]!, '  ')).toBe(true);
  });
});

describe('sortLogs', () => {
  const label = (l: LogInfo) => l.hostLabel;
  const sorted = (by: Parameters<typeof sortLogs>[1]) => ids(sortLogs(LOGS, by, label));

  it('sorts by start time', () => {
    expect(sorted('newest')).toEqual(['ps-today', 'ssh-web-renamed', 'ssh-web', 'serial', 'old']);
    expect(sorted('oldest')).toEqual(['old', 'serial', 'ssh-web', 'ssh-web-renamed', 'ps-today']);
  });

  it('sorts by host or terminal, ignoring case, newest first within one', () => {
    const named = (l: LogInfo) => (l.hostId === 'h1' ? 'Web' : l.hostLabel);
    expect(ids(sortLogs(LOGS, 'source', named))).toEqual([
      'serial',
      'ssh-web-renamed',
      'ssh-web',
      'ps-today',
      'old',
    ]);
  });

  it('sorts by kind in the listed order, with logs of before kinds last', () => {
    expect(sorted('kind')).toEqual(['ssh-web-renamed', 'ssh-web', 'serial', 'ps-today', 'old']);
  });

  it('sorts by device and by size', () => {
    expect(sorted('device')).toEqual(['ps-today', 'ssh-web-renamed', 'ssh-web', 'serial', 'old']);
    expect(sorted('size')).toEqual(['serial', 'ps-today', 'ssh-web-renamed', 'ssh-web', 'old']);
  });

  it('leaves the logs it was given alone', () => {
    const copy = [...LOGS];
    sortLogs(LOGS, 'oldest', label);
    expect(LOGS).toEqual(copy);
  });
});

describe('sources', () => {
  it('lists each source once, under its newest label, sorted', () => {
    expect(sources(LOGS, (l) => l.hostLabel)).toEqual([
      { key: 'label:/dev/ttyUSB0', label: '/dev/ttyUSB0' },
      { key: 'host:h1', label: 'web' },
      { key: 'label:Windows PowerShell', label: 'Windows PowerShell' },
      { key: 'label:zsh', label: 'zsh' },
    ]);
  });
});
