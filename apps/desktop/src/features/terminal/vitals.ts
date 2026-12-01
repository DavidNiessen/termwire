// SPDX-License-Identifier: GPL-3.0-or-later
/** Formatting the host vitals shown in the context bar (see `term_vitals`). */

export interface Vitals {
  load: number | null;
  cpus: number | null;
  cpuPercent: number | null;
  memoryTotal: number | null;
  memoryAvailable: number | null;
  diskTotal: number | null;
  diskAvailable: number | null;
  uptime: number | null;
}

/** How full something is: `ok`, `warn` from 80 %, `high` from 95 %. */
export type Level = 'ok' | 'warn' | 'high';

export function levelOf(percent: number): Level {
  return percent >= 95 ? 'high' : percent >= 80 ? 'warn' : 'ok';
}

/** Used share of `total` in percent, or `null`. */
export function usedPercent(total: number | null, available: number | null): number | null {
  if (total === null || available === null || total <= 0) return null;
  return Math.min(100, Math.max(0, ((total - available) / total) * 100));
}

/** `1.5 GB`, `512 MB`, `2.0 TB` (powers of 1024, as `free` and `df -h` show them). */
export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i] ?? 'B'}`;
}

/** `45m`, `3h`, `12d`. */
export function formatUptime(seconds: number): string {
  if (seconds < 3600) return `${Math.max(1, Math.floor(seconds / 60))}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86_400)}d`;
}

/** Whether there is anything to show. */
export function hasVitals(v: Vitals | null): v is Vitals {
  return (
    v !== null &&
    (v.load !== null ||
      v.cpuPercent !== null ||
      v.memoryTotal !== null ||
      v.diskTotal !== null ||
      v.uptime !== null)
  );
}

/** Load relative to the number of CPUs, as a percentage for the colour. */
export function loadPercent(v: Vitals): number | null {
  return v.load !== null && v.cpus ? (v.load / v.cpus) * 100 : null;
}
