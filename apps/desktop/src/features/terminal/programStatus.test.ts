// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it } from 'vitest';

import type { ProgramStatusRecord } from '@/lib/ipc';
import type { Tab, TerminalTab, WorkspaceTab } from '@/stores/app';

import {
  byUrgency,
  describeRecord,
  mostUrgent,
  needsYouList,
  newer,
  newlyNeedingUser,
  recordsOf,
  shownText,
  statusOfTab,
  terminalInView,
  useProgramStatus,
} from './programStatus';

const rec = (p: Partial<ProgramStatusRecord> & Pick<ProgramStatusRecord, 'state'>) =>
  ({
    id: '',
    kind: null,
    progress: null,
    app: null,
    title: null,
    msg: null,
    updatedAt: 0,
    ...p,
  }) satisfies ProgramStatusRecord;

const term = (id: string, workspace?: string): TerminalTab => ({
  id,
  kind: 'terminal',
  title: id,
  hostId: null,
  protocol: 'local',
  sessionId: null,
  status: 'connected',
  unread: false,
  workspace,
});

const split = (id: string, panes: string[], focused: string | null = null): WorkspaceTab => ({
  id,
  kind: 'workspace',
  title: id,
  layout: { type: 'leaf', id: panes[0] ?? '' } as unknown as WorkspaceTab['layout'],
  panes,
  zoomed: null,
  broadcast: false,
  focused,
});

const t = ((key: string, o?: Record<string, unknown>) =>
  o ? `${key}(${JSON.stringify(o)})` : key) as unknown as Parameters<typeof describeRecord>[0];

beforeEach(() => {
  useProgramStatus.setState({ byTab: {} });
});

describe('versions', () => {
  it('are newer when they come after, also across the wrap', () => {
    expect(newer(2, 1)).toBe(true);
    expect(newer(1, 1)).toBe(false);
    expect(newer(1, 2)).toBe(false);
    expect(newer(0, 0xffff_ffff)).toBe(true);
    expect(newer(0xffff_ffff, 0)).toBe(false);
  });
});

describe('urgency', () => {
  it('puts blocked before error, done, working and idle, then the latest first', () => {
    const list = [
      rec({ id: 'i', state: 'idle', updatedAt: 9 }),
      rec({ id: 'w', state: 'working', updatedAt: 9 }),
      rec({ id: 'd', state: 'done', updatedAt: 1 }),
      rec({ id: 'e', state: 'error', updatedAt: 1 }),
      rec({ id: 'b1', state: 'blocked', updatedAt: 1 }),
      rec({ id: 'b2', state: 'blocked', updatedAt: 5 }),
    ];
    expect([...list].sort(byUrgency).map((r) => r.id)).toEqual(['b2', 'b1', 'e', 'd', 'w', 'i']);
    expect(mostUrgent(list)?.id).toBe('b2');
    expect(mostUrgent([])).toBeNull();
  });

  it('aggregates a split from its terminal panes', () => {
    const tabs: Tab[] = [term('a', 's'), term('b', 's'), split('s', ['a', 'b'])];
    const byTab = {
      a: { session: 'x', version: 1, live: [rec({ state: 'working' })], ended: [] },
      b: { session: 'y', version: 1, live: [], ended: [rec({ id: 'r', state: 'done' })] },
    };
    expect(statusOfTab(tabs[2]!, tabs, byTab)?.id).toBe('r');
    expect(statusOfTab(tabs[0]!, tabs, byTab)?.state).toBe('working');
  });
});

describe('the needs-you list', () => {
  it('lists blocked terminals and unseen results, most urgent first', () => {
    const tabs: Tab[] = [term('a'), term('b'), term('c'), term('d')];
    const byTab = {
      a: { session: 'x', version: 1, live: [rec({ state: 'working' })], ended: [] },
      b: {
        session: 'x',
        version: 1,
        live: [rec({ state: 'done', updatedAt: 3 }), rec({ id: 'q', state: 'blocked' })],
        ended: [],
      },
      c: { session: null, version: null, live: [], ended: [rec({ state: 'error', updatedAt: 1 })] },
      d: { session: 'x', version: 1, live: [rec({ state: 'done', updatedAt: 7 })], ended: [] },
    };
    const list = needsYouList(tabs, byTab);
    expect(list.map((i) => [i.tabId, i.record.state, i.count])).toEqual([
      ['b', 'blocked', 2],
      ['c', 'error', 1],
      ['d', 'done', 1],
    ]);
  });
});

describe('the store', () => {
  const store = () => useProgramStatus.getState();

  it('keeps the newest snapshot of a session', () => {
    store().apply('t', 's1', 2, [rec({ state: 'working' })]);
    store().apply('t', 's1', 1, [rec({ state: 'idle' })]);
    expect(recordsOf(store().byTab.t)[0]?.state).toBe('working');
    store().apply('t', 's1', 3, [rec({ state: 'blocked' })]);
    expect(recordsOf(store().byTab.t)[0]?.state).toBe('blocked');
    // A new session starts its versions again.
    store().apply('t', 's2', 1, [rec({ state: 'idle' })]);
    expect(recordsOf(store().byTab.t)[0]?.state).toBe('idle');
  });

  it('keeps unseen results when the session ends, until seen', () => {
    store().apply('t', 's1', 1, [
      rec({ id: 'a', state: 'blocked' }),
      rec({ id: 'b', state: 'done' }),
      rec({ id: 'c', state: 'error' }),
    ]);
    store().ended('t');
    expect(recordsOf(store().byTab.t).map((r) => r.id)).toEqual(['b', 'c']);
    store().apply('t', 's2', 1, [rec({ id: 'w', state: 'working' })]);
    expect(recordsOf(store().byTab.t).map((r) => r.id)).toEqual(['b', 'c', 'w']);
    store().seen('t');
    expect(recordsOf(store().byTab.t).map((r) => r.id)).toEqual(['w']);
    store().ended('t');
    expect(store().byTab.t).toBeUndefined();
  });

  it('forgets closed terminals', () => {
    store().apply('a', 's', 1, [rec({ state: 'done' })]);
    store().apply('b', 's', 1, [rec({ state: 'done' })]);
    const before = store().byTab;
    store().prune(new Set(['a', 'b']));
    expect(store().byTab).toBe(before);
    store().prune(new Set(['b']));
    expect(Object.keys(store().byTab)).toEqual(['b']);
  });
});

describe('texts', () => {
  it('are one line without controls or invisible format characters', () => {
    const rlo = String.fromCharCode(0x202e);
    const isolate = String.fromCharCode(0x2066);
    const zwj = String.fromCharCode(0x200d);
    expect(shownText(`evil${rlo}txt.exe`)).toBe('eviltxt.exe');
    expect(shownText(`a${isolate}b\x1b[2J\nc\x9b`)).toBe('ab [2J c');
    expect(shownText(`👩${zwj}💻`)).toBe(`👩${zwj}💻`);
    expect(shownText('x'.repeat(300), 10)).toBe(`${'x'.repeat(9)}…`);
    expect(shownText(null)).toBe('');
  });

  it('describe a record with its program, state, progress and message', () => {
    const r = rec({
      state: 'blocked',
      kind: 'permission',
      progress: 40,
      title: 'Claude',
      msg: 'Allow?',
    });
    expect(describeRecord(t, r, 'router')).toBe(
      'programStatus.inTerminal({"text":"Claude · programStatus.withProgress({\\"state\\":\\"programStatus.blocked.permission\\",\\"progress\\":40}): Allow?","terminal":"router"})',
    );
    expect(describeRecord(t, rec({ state: 'done', app: 'make' }))).toBe(
      'make · programStatus.state.done',
    );
  });
});

describe('notifications', () => {
  it('are for records that newly need the user', () => {
    const prev = [rec({ id: 'a', state: 'working' }), rec({ id: 'b', state: 'blocked' })];
    const next = [
      rec({ id: 'a', state: 'blocked', kind: 'question' }),
      rec({ id: 'b', state: 'blocked' }),
      rec({ id: 'c', state: 'done' }),
      rec({ id: 'd', state: 'working' }),
    ];
    expect(newlyNeedingUser(prev, next).map((r) => r.id)).toEqual(['a', 'c']);
    const again = [rec({ id: 'a', state: 'blocked', kind: 'auth' })];
    expect(newlyNeedingUser(next, again).map((r) => r.id)).toEqual(['a']);
  });
});

describe('the terminal in view', () => {
  it('is the active terminal or the focused terminal pane of the active split', () => {
    const tabs: Tab[] = [term('a'), term('p', 's'), term('q', 's'), split('s', ['p', 'q'], 'q')];
    expect(terminalInView(tabs, 'a')).toBe('a');
    expect(terminalInView(tabs, 's')).toBe('q');
    expect(terminalInView(tabs, 'vault')).toBeNull();
  });
});
