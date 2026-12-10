// SPDX-License-Identifier: GPL-3.0-or-later
/** Filtering, searching and sorting of the session logs listed in the Logs view. */
import type { LogInfo, LogKind } from '@/lib/ipc';

/** A log's kind, with `other` for logs recorded before the kind was stored. */
export type KindFilter = LogKind | 'other';

export type TimeFilter = 'any' | 'today' | 'week' | 'month';

export type SortBy = 'newest' | 'oldest' | 'source' | 'kind' | 'device' | 'size';

export const SORTS: readonly SortBy[] = ['newest', 'oldest', 'source', 'kind', 'device', 'size'];

/** The kinds in the order they are listed in (the filter) and sorted by. */
export const KINDS: readonly KindFilter[] = [
  'ssh',
  'mosh',
  'telnet',
  'serial',
  'local',
  'container',
  'other',
];

export interface LogFilters {
  /** Matched against the name, comment and device (the output is searched by the core). */
  query: string;
  kind: KindFilter | 'all';
  /** A {@link sourceKey}, or `all`. */
  source: string;
  /** A device name, or `all`. */
  device: string;
  time: TimeFilter;
  bookmarkedOnly: boolean;
}

export const NO_FILTERS: LogFilters = {
  query: '',
  kind: 'all',
  source: 'all',
  device: 'all',
  time: 'any',
  bookmarkedOnly: false,
};

/** Whether any filter other than the search is set. */
export function filtering(f: LogFilters): boolean {
  return (
    f.kind !== 'all' ||
    f.source !== 'all' ||
    f.device !== 'all' ||
    f.time !== 'any' ||
    f.bookmarkedOnly
  );
}

export function kindOf(l: LogInfo): KindFilter {
  return l.kind ?? 'other';
}

/**
 * What a log was recorded in: its saved host (so a host renamed since still counts as one),
 * else its label (a terminal profile, a serial port, a quick connection's address).
 */
export function sourceKey(l: LogInfo): string {
  return l.hostId ? `host:${l.hostId}` : `label:${l.hostLabel}`;
}

const DAY = 86_400_000;

/** Midnight (local time) of the day `t` is in. */
function startOfDay(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function since(time: TimeFilter, now: number): number {
  switch (time) {
    case 'any':
      return -Infinity;
    case 'today':
      return startOfDay(now);
    case 'week':
      return startOfDay(now) - 6 * DAY;
    case 'month':
      return startOfDay(now) - 29 * DAY;
  }
}

/** Whether the name, comment or device of `l` contains `query` (ignoring case). */
export function matchesText(l: LogInfo, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [l.hostLabel, l.comment ?? '', l.deviceName].some((s) => s.toLowerCase().includes(q));
}

/** The logs that pass every filter but the search, in the order given. */
export function applyFilters(logs: readonly LogInfo[], f: LogFilters, now: number): LogInfo[] {
  const from = since(f.time, now);
  return logs.filter(
    (l) =>
      (f.kind === 'all' || kindOf(l) === f.kind) &&
      (f.source === 'all' || sourceKey(l) === f.source) &&
      (f.device === 'all' || l.deviceName === f.device) &&
      (l.startedAt ?? 0) >= from &&
      (!f.bookmarkedOnly || l.bookmarked),
  );
}

const newest = (a: LogInfo, b: LogInfo) => (b.startedAt ?? 0) - (a.startedAt ?? 0);
const text = (a: string, b: string) =>
  a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });

/**
 * `logs` sorted by `by`: by start time, by host or terminal (`label` names a log, so a saved
 * host sorts under its current name), by kind (in the order of {@link KINDS}), by device or
 * largest first. Logs that tie are listed newest first.
 */
export function sortLogs(
  logs: readonly LogInfo[],
  by: SortBy,
  label: (l: LogInfo) => string,
): LogInfo[] {
  const order = (a: LogInfo, b: LogInfo): number => {
    switch (by) {
      case 'newest':
        return 0;
      case 'oldest':
        return -newest(a, b);
      case 'source':
        return text(label(a), label(b));
      case 'kind':
        return KINDS.indexOf(kindOf(a)) - KINDS.indexOf(kindOf(b));
      case 'device':
        return text(a.deviceName, b.deviceName);
      case 'size':
        return (b.bytes ?? 0) - (a.bytes ?? 0);
    }
  };
  return [...logs].sort((a, b) => order(a, b) || newest(a, b));
}

/** The hosts and terminals the logs were recorded in, for the filter: key and label, by label. */
export function sources(
  logs: readonly LogInfo[],
  label: (l: LogInfo) => string,
): { key: string; label: string }[] {
  const seen = new Map<string, string>();
  for (const l of [...logs].sort(newest)) {
    if (!seen.has(sourceKey(l))) seen.set(sourceKey(l), label(l));
  }
  return [...seen]
    .map(([key, name]) => ({ key, label: name }))
    .sort((a, b) => text(a.label, b.label));
}
