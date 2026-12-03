// SPDX-License-Identifier: GPL-3.0-or-later
/** The list of the history popup: the session's commands and the host's history, filtered. */
import { matchIndexes } from './autocomplete/match';

export interface HistoryEntry {
  command: string;
  /** Runs counted by the history index (session commands count once). */
  count: number;
  /** From this terminal session. */
  session: boolean;
  /** When it last ran (ms since the epoch), when known. */
  at: number | null;
  /** Its exit status (session commands). */
  exit: number | null;
  /** The directory it ran in (session commands). */
  cwd: string | null;
}

/** A finished command of the session. */
export interface SessionCommand {
  command: string;
  exit: number | null;
  cwd: string | null;
  /** When it finished (ms since the epoch). */
  at: number | null;
}

/** A command of the stored history (`history_list`). */
export interface StoredCommand {
  command: string;
  count: number;
  /** Last use in unix seconds, 0 when unknown (absent from older cores). */
  lastUsed?: number | null;
}

/**
 * Ranks `entries` (most recent first) for `query`: without one, as they are; with one, prefix
 * matches first, then substring, then all words, then fuzzy matches, the most recent first in
 * each group.
 */
export function rankHistory(entries: HistoryEntry[], query: string): HistoryEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  const words = q.split(/\s+/);
  const scored: { e: HistoryEntry; tier: number; i: number }[] = [];
  entries.forEach((e, i) => {
    const c = e.command.toLowerCase();
    let tier: number;
    if (c.startsWith(q)) tier = 0;
    else if (c.includes(q)) tier = 1;
    else if (words.every((part) => c.includes(part))) tier = 2;
    else if (matchIndexes(c, q).length) tier = 3;
    else return;
    scored.push({ e, tier, i });
  });
  scored.sort((a, b) => a.tier - b.tier || a.i - b.i);
  return scored.map((s) => s.e);
}

/**
 * The session's commands (oldest first, as they ran) and the stored history, merged into one
 * list without duplicates, the most recent first: the session's commands, then the stored
 * ones by their last use (those without a time after them, most used first). Commands in
 * `removed` (with when they were removed) are left out unless they ran again since.
 */
export function mergeHistory(
  session: SessionCommand[],
  stored: StoredCommand[],
  removed: ReadonlyMap<string, number> = new Map(),
): HistoryEntry[] {
  const seen = new Set<string>();
  const out: HistoryEntry[] = [];
  /** Whether `command` is new to the list (and not removed after it last ran). */
  const fresh = (command: string, at: number | null) => {
    if (!command || seen.has(command)) return false;
    seen.add(command);
    const gone = removed.get(command);
    return gone === undefined || (at ?? 0) > gone;
  };
  for (const s of [...session].reverse()) {
    const command = s.command.trim();
    if (!fresh(command, s.at)) continue;
    out.push({ command, count: 1, session: true, at: s.at, exit: s.exit, cwd: s.cwd });
  }
  // `history_list` lists the most used first; a stable sort keeps that order among the
  // commands without a time.
  const byRecency = stored
    .map((h, i) => ({ h, i, at: (h.lastUsed ?? 0) > 0 ? (h.lastUsed ?? 0) * 1000 : null }))
    .sort((a, b) => (b.at ?? -1) - (a.at ?? -1) || a.i - b.i);
  for (const { h, at } of byRecency) {
    const command = h.command.trim();
    if (!fresh(command, at)) continue;
    out.push({ command, count: h.count, session: false, at, exit: null, cwd: null });
  }
  return out;
}

/** How long ago `at` was, in the largest whole unit (`{ value: 5, unit: 'minute' }`). */
export function ago(
  at: number,
  now: number,
): { value: number; unit: 'second' | 'minute' | 'hour' | 'day' | 'week' | 'month' | 'year' } {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return { value: s, unit: 'second' };
  const m = Math.floor(s / 60);
  if (m < 60) return { value: m, unit: 'minute' };
  const h = Math.floor(m / 60);
  if (h < 24) return { value: h, unit: 'hour' };
  const d = Math.floor(h / 24);
  if (d < 7) return { value: d, unit: 'day' };
  if (d < 30) return { value: Math.floor(d / 7), unit: 'week' };
  if (d < 365) return { value: Math.floor(d / 30), unit: 'month' };
  return { value: Math.floor(d / 365), unit: 'year' };
}

/** The last part of a directory, `~` for the home directory (`/srv/app/web` → `web`). */
export function shortDir(cwd: string): string {
  const trimmed = cwd.replace(/[\\/]+$/, '');
  if (!trimmed) return '/';
  return trimmed.split(/[\\/]/).at(-1) ?? trimmed;
}
