// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { formatBytes, formatUptime, hasVitals, levelOf, loadPercent, usedPercent } from './vitals';

const none = {
  load: null,
  cpus: null,
  cpuPercent: null,
  memoryTotal: null,
  memoryAvailable: null,
  diskTotal: null,
  diskAvailable: null,
  uptime: null,
};

describe('vitals', () => {
  it('formats sizes and uptime', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536 * 1024 * 1024)).toBe('1.5 GB');
    expect(formatBytes(200 * 1024 ** 3)).toBe('200 GB');
    expect(formatUptime(30)).toBe('1m');
    expect(formatUptime(7200)).toBe('2h');
    expect(formatUptime(3 * 86_400 + 5)).toBe('3d');
  });

  it('computes how full things are', () => {
    expect(usedPercent(100, 25)).toBe(75);
    expect(usedPercent(0, 0)).toBeNull();
    expect(usedPercent(null, 1)).toBeNull();
    expect(levelOf(50)).toBe('ok');
    expect(levelOf(85)).toBe('warn');
    expect(levelOf(99)).toBe('high');
    expect(loadPercent({ ...none, load: 2, cpus: 4 })).toBe(50);
    expect(loadPercent({ ...none, load: 2 })).toBeNull();
  });

  it('knows when there is nothing to show', () => {
    expect(hasVitals(null)).toBe(false);
    expect(hasVitals(none)).toBe(false);
    expect(hasVitals({ ...none, uptime: 5 })).toBe(true);
  });
});
