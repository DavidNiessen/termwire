// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * What programs in the terminals report they are doing (`OSC 7501`, and `OSC 9;4` progress until
 * a program sends `OSC 7501`): kept by the core per session and sent here as it changes (see
 * `term_intel::status`). Each terminal tab shows its most urgent record; the "Needs you" list
 * gathers the terminals that are blocked, failed or done.
 *
 * Records of a session that ended keep their `done` and `error` results until they are seen; its
 * `working`, `blocked` and `idle` records end with it. A terminal is seen when it is the pane you
 * are in (the active tab, or the focused pane of the active split) while the window has focus.
 *
 * Every text comes from the program: it is shown as plain text, never as markup, without control
 * or invisible format characters (bidi overrides could make it read as something else).
 */
import type { TFunction } from 'i18next';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';

import type { BlockedKind, ProgramState, ProgramStatusRecord } from '@/lib/ipc';
import { useApp, type Tab } from '@/stores/app';

/**
 * The terminal's answer to `OSC 7501 ; ?`: the states and kinds it accepts (the same as
 * `term_intel::status::QUERY_REPLY`).
 */
export const STATUS_QUERY_REPLY =
  '\x1b]7501;?states=idle,working,blocked,done,error,clear:kinds=permission,question,auth\x1b\\';

/** The records of one terminal tab. */
export interface TerminalStatus {
  /** The session the live records are from (a token of the terminal, per session it opens). */
  session: string | null;
  /** The version of the live records (see `SessionEvent::ProgramStatus`); `null`: none yet. */
  version: number | null;
  /** Records of the running session, as the core sent them last. */
  live: ProgramStatusRecord[];
  /** The `done` and `error` records of sessions that ended, not seen yet. */
  ended: ProgramStatusRecord[];
}

/** `done` and `error` records kept of ended sessions, per terminal. */
const MAX_ENDED = 64;

interface StatusStore {
  /** By terminal tab id. */
  byTab: Record<string, TerminalStatus>;
  /** Takes a snapshot of session `session`'s records, unless an older one than shown. */
  apply: (tabId: string, session: string, version: number, records: ProgramStatusRecord[]) => void;
  /** The session ended: its programs did too, their unseen results stay. */
  ended: (tabId: string) => void;
  /** The terminal was seen: results go, live records stay. */
  seen: (tabId: string) => void;
  /** Forgets terminals that are no longer open (all but `keep`). */
  prune: (keep: ReadonlySet<string>) => void;
}

/** Whether version `a` came after `b` (versions grow by one per change and wrap at 2³²). */
export function newer(a: number, b: number): boolean {
  const d = (a - b) >>> 0;
  return d !== 0 && d < 0x8000_0000;
}

/** Whether a state is a result to see (it outlives its program until seen). */
export function isResult(state: ProgramState): boolean {
  return state === 'done' || state === 'error';
}

/** Whether a state asks for the user: blocked, or a result not seen yet. */
export function needsUser(state: ProgramState): boolean {
  return state === 'blocked' || isResult(state);
}

const EMPTY_STATUS: TerminalStatus = { session: null, version: null, live: [], ended: [] };

export const useProgramStatus = create<StatusStore>()((set) => ({
  byTab: {},
  apply: (tabId, session, version, records) =>
    set((s) => {
      const cur = s.byTab[tabId] ?? EMPTY_STATUS;
      const same = cur.session === session;
      if (same && cur.version !== null && !newer(version, cur.version)) return s;
      return {
        byTab: { ...s.byTab, [tabId]: { ...cur, session, version, live: records } },
      };
    }),
  ended: (tabId) =>
    set((s) => {
      const cur = s.byTab[tabId];
      if (!cur) return s;
      const ended = [...cur.ended, ...cur.live.filter((r) => isResult(r.state))].slice(-MAX_ENDED);
      if (ended.length === 0) {
        return {
          byTab: Object.fromEntries(Object.entries(s.byTab).filter(([id]) => id !== tabId)),
        };
      }
      return {
        byTab: { ...s.byTab, [tabId]: { session: null, version: null, live: [], ended } },
      };
    }),
  seen: (tabId) =>
    set((s) => {
      const cur = s.byTab[tabId];
      if (!cur || !hasResults(cur)) return s;
      return {
        byTab: {
          ...s.byTab,
          [tabId]: { ...cur, ended: [], live: cur.live.filter((r) => !isResult(r.state)) },
        },
      };
    }),
  prune: (keep) =>
    set((s) => {
      const entries = Object.entries(s.byTab);
      const kept = entries.filter(([id]) => keep.has(id));
      return kept.length === entries.length ? s : { byTab: Object.fromEntries(kept) };
    }),
}));

/** Whether a terminal has results not seen yet. */
export function hasResults(st: TerminalStatus | undefined): boolean {
  return Boolean(st && (st.ended.length > 0 || st.live.some((r) => isResult(r.state))));
}

/** All records of a terminal: the results of ended sessions, then the running session's. */
export function recordsOf(st: TerminalStatus | undefined): ProgramStatusRecord[] {
  if (!st) return [];
  return st.ended.length > 0 ? [...st.ended, ...st.live] : st.live;
}

const URGENCY: Record<ProgramState, number> = {
  blocked: 4,
  error: 3,
  done: 2,
  working: 1,
  idle: 0,
};

/** How much a record asks for the user (blocked > error > done > working > idle). */
export function urgency(r: ProgramStatusRecord): number {
  return URGENCY[r.state];
}

/** Sorts most urgent first, then most recently updated first. */
export function byUrgency(a: ProgramStatusRecord, b: ProgramStatusRecord): number {
  return urgency(b) - urgency(a) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
}

/** The most urgent of `records` (the latest of equally urgent ones). */
export function mostUrgent(records: readonly ProgramStatusRecord[]): ProgramStatusRecord | null {
  let best: ProgramStatusRecord | null = null;
  for (const r of records) if (!best || byUrgency(r, best) < 0) best = r;
  return best;
}

/**
 * What a tab shows: its terminal's most urgent record; a split's most urgent of its terminal
 * panes'. `null`: nothing to show.
 */
export function statusOfTab(
  tab: Tab,
  tabs: readonly Tab[],
  byTab: Readonly<Record<string, TerminalStatus>>,
): ProgramStatusRecord | null {
  if (tab.kind === 'terminal') return mostUrgent(recordsOf(byTab[tab.id]));
  if (tab.kind !== 'workspace') return null;
  const all: ProgramStatusRecord[] = [];
  for (const id of tab.panes) {
    const pane = tabs.find((t) => t.id === id);
    if (pane?.kind === 'terminal') all.push(...recordsOf(byTab[id]));
  }
  return mostUrgent(all);
}

/** A terminal that needs you: blocked, or with a result not seen yet. */
export interface NeedsYouItem {
  /** The terminal tab (perhaps a pane of a split). */
  tabId: string;
  /** Its most urgent record that needs you. */
  record: ProgramStatusRecord;
  /** How many of its records need you. */
  count: number;
}

/** The terminals that need you, most urgent first, then the most recent first. */
export function needsYouList(
  tabs: readonly Tab[],
  byTab: Readonly<Record<string, TerminalStatus>>,
): NeedsYouItem[] {
  return needsYouOf(terminalIds(tabs), byTab);
}

/** The ids of the terminal tabs and panes in `tabs`. */
function terminalIds(tabs: readonly Tab[]): string[] {
  return tabs.flatMap((t) => (t.kind === 'terminal' ? [t.id] : []));
}

/** `needsYouList` of terminals `ids`. */
function needsYouOf(
  ids: readonly string[],
  byTab: Readonly<Record<string, TerminalStatus>>,
): NeedsYouItem[] {
  const items: NeedsYouItem[] = [];
  for (const id of ids) {
    const waiting = recordsOf(byTab[id]).filter((r) => needsUser(r.state));
    const record = mostUrgent(waiting);
    if (record) items.push({ tabId: id, record, count: waiting.length });
  }
  return items.sort((a, b) => byUrgency(a.record, b.record));
}

/**
 * The terminals that need you, for components (stable while nothing changes). It follows which
 * terminals there are, not every change to the tabs (titles, activity).
 */
export function useNeedsYou(): NeedsYouItem[] {
  const ids = useApp(useShallow((s) => terminalIds(s.tabs)));
  const byTab = useProgramStatus((s) => s.byTab);
  return needsYouCached(ids, byTab);
}

let cache: {
  ids: readonly string[];
  byTab: Readonly<Record<string, TerminalStatus>>;
  items: NeedsYouItem[];
} | null = null;

function needsYouCached(
  ids: readonly string[],
  byTab: Readonly<Record<string, TerminalStatus>>,
): NeedsYouItem[] {
  if (cache?.ids !== ids || cache.byTab !== byTab) {
    cache = { ids, byTab, items: needsYouOf(ids, byTab) };
  }
  return cache.items;
}

/* eslint-disable no-control-regex */
/** C0 and C1 controls and DEL. */
const CONTROLS = /[\x00-\x1f\x7f-\x9f]/g;
/**
 * Invisible format characters that could reorder or hide text: bidi marks, embeddings,
 * overrides and isolates, zero-width spaces, word joiners, tags (the zero-width joiners that
 * emoji need stay).
 */
const INVISIBLE =
  /[\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb]|\udb40[\udc01\udc20-\udc7f]/g;

/** Longest text shown of a program's message or title. */
const MAX_SHOWN = 240;

/** A program's text as shown: one line, no control or invisible characters, shortened. */
export function shownText(text: string | null | undefined, max = MAX_SHOWN): string {
  if (!text) return '';
  const s = text.replace(CONTROLS, ' ').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** The record's state in words: "Working (40%)", "Needs permission", "Done". */
export function stateLabel(t: TFunction, r: ProgramStatusRecord): string {
  const base =
    r.state === 'blocked'
      ? t(`programStatus.blocked.${(r.kind ?? 'generic') satisfies BlockedKind | 'generic'}`)
      : t(`programStatus.state.${r.state}`);
  return r.progress !== null
    ? t('programStatus.withProgress', { state: base, progress: r.progress })
    : base;
}

/** What the program is (its title, else its app id), if it said. */
export function programName(r: ProgramStatusRecord): string {
  return shownText(r.title, 80) || shownText(r.app, 64);
}

/**
 * The record in one line, for tooltips and screen readers: "Claude · Needs permission: Allow
 * edits to main.rs? (in Build server)".
 */
export function describeRecord(t: TFunction, r: ProgramStatusRecord, where?: string): string {
  const name = programName(r);
  const msg = shownText(r.msg);
  const head = name ? `${name} · ${stateLabel(t, r)}` : stateLabel(t, r);
  const text = msg ? `${head}: ${msg}` : head;
  return where ? t('programStatus.inTerminal', { text, terminal: where }) : text;
}

/**
 * The records of `next` that newly ask for the user compared with `prev`: blocked, done or
 * failed now and not before (or blocked for something else).
 */
export function newlyNeedingUser(
  prev: readonly ProgramStatusRecord[],
  next: readonly ProgramStatusRecord[],
): ProgramStatusRecord[] {
  const before = new Map(prev.map((r) => [r.id, r]));
  return next.filter((r) => {
    if (!needsUser(r.state)) return false;
    const old = before.get(r.id);
    return old?.state !== r.state || (r.state === 'blocked' && old.kind !== r.kind);
  });
}

/** Shows terminal tab `id`: its tab, or the split it is a pane of with it focused. */
export function showTerminal(id: string): void {
  const s = useApp.getState();
  const tab = s.tabs.find((t) => t.id === id);
  if (!tab) return;
  const ws = tab.kind === 'terminal' ? tab.workspace : undefined;
  s.activate(ws ?? id);
  if (ws) {
    const split = useApp.getState().tabs.find((t) => t.id === ws);
    if (split?.kind === 'workspace' && split.zoomed && split.zoomed !== id) {
      s.updateTab(ws, { zoomed: null });
    }
    s.focusPane(ws, id);
  }
}

/** The terminal tab you are in now: the active tab, or the focused pane of the active split. */
export function terminalInView(tabs: readonly Tab[], activeTab: string): string | null {
  const tab = tabs.find((t) => t.id === activeTab);
  if (tab?.kind === 'terminal') return tab.id;
  if (tab?.kind !== 'workspace') return null;
  const id = tab.focused ?? tab.panes[0];
  return tabs.find((t) => t.id === id)?.kind === 'terminal' ? (id ?? null) : null;
}
