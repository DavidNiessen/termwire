// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Ipc from '@/lib/ipc';
import { useApp, type Tab, type TerminalTab } from '@/stores/app';

import { useShownDirs } from '../sftp/store';
import { leaf } from '../workspaces/paneTree';
import { OPEN_TABS_DOC, pruneSavedLogs, restoreTabs, snapshot, type SavedTabs } from './restore';
import { logDoc } from './savedLog';

/** The settings documents of the vault, for `pruneSavedLogs`. */
const docs = new Map<string, unknown>();

vi.mock('@/lib/ipc', async (original) => ({
  ...(await original<typeof Ipc>()),
  commands: {
    listSettings: (prefix: string) =>
      Promise.resolve([...docs.keys()].filter((n) => n.startsWith(prefix)).sort()),
    getSettings: (name: string) => Promise.resolve(docs.get(name) ?? null),
    deleteSettings: (name: string) => {
      docs.delete(name);
      return Promise.resolve(null);
    },
  },
}));

const term = (id: string, extra: Partial<TerminalTab> = {}): TerminalTab => ({
  id,
  kind: 'terminal',
  title: id,
  hostId: `host-${id}`,
  protocol: 'ssh',
  sessionId: 'secret-session',
  status: 'connected',
  unread: true,
  ...extra,
});

describe('restoring tabs', () => {
  it('saves references only and restores tabs and splits as new connections', () => {
    const tabs: Tab[] = [
      term('a', { customTitle: true }),
      { id: 'log', kind: 'log', title: 'log', logId: 'l' },
      {
        id: 'w',
        kind: 'workspace',
        title: 'W',
        // p2 on top, p1 below it, p2 taking a third.
        layout: {
          type: 'split',
          direction: 'column',
          children: [leaf('p2'), leaf('p1')],
          sizes: [1 / 3, 2 / 3],
        },
        panes: ['p2', 'p1'],
        zoomed: 'p1',
        broadcast: true,
        focused: 'p2',
      },
      term('p2', { workspace: 'w', protocol: 'local', hostId: null, cwd: '/srv' }),
      term('p1', { workspace: 'w' }),
    ];
    const snap = snapshot(tabs, 'w');
    expect(snap.active).toBe(1);
    expect(JSON.stringify(snap)).not.toContain('secret-session');
    expect(snap.tabs.map((t) => t.kind)).toEqual(['terminal', 'workspace']);

    const { tabs: restored, active } = restoreTabs(snap);
    expect(restored).toHaveLength(4);
    const [a, ws, p2, p1] = restored;
    expect(a).toMatchObject({ kind: 'terminal', title: 'a', hostId: 'host-a', customTitle: true });
    expect(a?.kind === 'terminal' && a.status).toBe('connecting');
    expect(a?.kind === 'terminal' && a.sessionId).toBeNull();
    expect(ws?.kind === 'workspace' && ws.panes).toEqual([p2?.id, p1?.id]);
    // The layout comes back with the new pane ids; zoom is not restored.
    expect(ws?.kind === 'workspace' && ws.layout).toEqual({
      type: 'split',
      direction: 'column',
      children: [leaf(p2?.id ?? ''), leaf(p1?.id ?? '')],
      sizes: [1 / 3, 2 / 3],
    });
    expect(ws?.kind === 'workspace' && ws.zoomed).toBeNull();
    // Broadcast is never restored on.
    expect(ws?.kind === 'workspace' && ws.broadcast).toBe(false);
    expect(p2).toMatchObject({ protocol: 'local', cwd: '/srv', workspace: ws?.id });
    expect(active).toBe(ws?.id);
  });

  it('restores file explorer tabs and splits that mix terminals and file explorers', () => {
    useShownDirs.setState({ dirs: { y: { place: 'local', path: '/home/you' } } });
    const tabs: Tab[] = [
      {
        id: 'x',
        kind: 'explorer',
        title: 'web-1: app',
        place: { kind: 'remote', hostId: 'h1', path: '/srv/app' },
      },
      {
        id: 'w',
        kind: 'workspace',
        title: 'Mixed',
        layout: {
          type: 'split',
          direction: 'row',
          children: [leaf('t'), leaf('y')],
          sizes: [0.6, 0.4],
        },
        panes: ['t', 'y'],
        zoomed: null,
        broadcast: false,
        focused: 'y',
      },
      term('t', { workspace: 'w', protocol: 'local', hostId: null, cwd: '/srv' }),
      {
        id: 'y',
        kind: 'explorer',
        title: 'Home',
        customTitle: true,
        // The home folder: saved as the folder it showed.
        place: { kind: 'local', path: null },
        workspace: 'w',
      },
    ];
    const snap = snapshot(tabs, 'w');
    expect(snap.active).toBe(1);
    expect(snap.tabs.map((t) => t.kind)).toEqual(['explorer', 'workspace']);
    const { tabs: restored, active } = restoreTabs(snap);
    expect(restored).toHaveLength(4);
    const [x, ws, t, y] = restored;
    expect(x).toMatchObject({
      kind: 'explorer',
      title: 'web-1: app',
      place: { kind: 'remote', hostId: 'h1', path: '/srv/app' },
    });
    expect(x?.id).not.toBe('x');
    expect(ws?.kind === 'workspace' && ws.panes).toEqual([t?.id, y?.id]);
    expect(ws?.kind === 'workspace' && ws.layout).toEqual({
      type: 'split',
      direction: 'row',
      children: [leaf(t?.id ?? ''), leaf(y?.id ?? '')],
      sizes: [0.6, 0.4],
    });
    expect(t).toMatchObject({ kind: 'terminal', cwd: '/srv', workspace: ws?.id });
    expect(y).toMatchObject({
      kind: 'explorer',
      title: 'Home',
      customTitle: true,
      place: { kind: 'local', path: '/home/you' },
      workspace: ws?.id,
    });
    expect(active).toBe(ws?.id);
  });

  it('restores two-pane file explorer tabs of older versions as splits', () => {
    const { tabs, active } = restoreTabs({
      tabs: [
        {
          kind: 'explorer',
          title: 'web-1: app',
          left: { kind: 'remote', hostId: 'h1', path: '/srv/app' },
          right: { kind: 'local', path: null },
        },
        {
          kind: 'explorer',
          title: 'Downloads',
          customTitle: true,
          left: { kind: 'local', path: '/home/you/Downloads' },
          right: null,
        },
      ] as never,
      active: 1,
    });
    expect(tabs).toHaveLength(4);
    const [ws, left, right, single] = tabs;
    expect(ws).toMatchObject({ kind: 'workspace', title: 'web-1: app' });
    expect(ws?.kind === 'workspace' && ws.layout).toEqual({
      type: 'split',
      direction: 'row',
      children: [leaf(left?.id ?? ''), leaf(right?.id ?? '')],
      sizes: [0.5, 0.5],
    });
    expect(left).toMatchObject({
      kind: 'explorer',
      place: { kind: 'remote', hostId: 'h1', path: '/srv/app' },
      workspace: ws?.id,
    });
    expect(right).toMatchObject({ place: { kind: 'local', path: null }, workspace: ws?.id });
    expect(single).toMatchObject({
      title: 'Downloads',
      customTitle: true,
      place: { kind: 'local', path: '/home/you/Downloads' },
      workspace: undefined,
    });
    expect(active).toBe(single?.id);
  });

  it('skips saved file explorers it does not understand', () => {
    const { tabs } = restoreTabs({
      tabs: [
        { kind: 'explorer', title: 'x', place: { kind: 'ftp' } as never },
        { kind: 'explorer', title: 'y', place: { kind: 'local', path: 3 } as never },
        // An old two-pane tab whose second pane is unreadable: a single file explorer.
        {
          kind: 'explorer',
          title: 'z',
          left: { kind: 'local', path: '/tmp' },
          right: { kind: 'remote' } as never,
        } as never,
        // A split whose file explorer is unreadable: the terminal on its own.
        {
          kind: 'workspace',
          title: 'w',
          panes: [
            { title: 'sh', hostId: null, protocol: 'local' },
            { kind: 'explorer', title: 'bad', place: { kind: 'ftp' } as never },
          ],
          layout: null,
        },
      ],
      active: null,
    });
    expect(tabs).toEqual([
      expect.objectContaining({ title: 'y', place: { kind: 'local', path: null } }),
      expect.objectContaining({ title: 'z', place: { kind: 'local', path: '/tmp' } }),
      expect.objectContaining({ kind: 'terminal', title: 'sh', workspace: undefined }),
    ]);
  });
});

describe('resuming programs', () => {
  const vim = { argv: ['vim', 'notes.md'], cwd: '/home/me', first: false };

  it('saves the program a terminal is to run again, only with "Resume programs"', () => {
    const tabs: Tab[] = [
      term('a', { resume: vim }),
      // Reopened and not run yet (asking): kept for the next start.
      term('b', { resume: null, resumePending: { ...vim, argv: ['htop'] } }),
      term('c', { resume: null }),
    ];
    const on = snapshot(tabs, 'a', undefined, { resume: true });
    const saved = on.tabs.map((t) => (t.kind === 'terminal' ? t.tab.resume : 'other'));
    expect(saved).toEqual([vim, { ...vim, argv: ['htop'] }, undefined]);
    const off = snapshot(tabs, 'a');
    expect(off.tabs.every((t) => t.kind === 'terminal' && !('resume' in t.tab))).toBe(true);
  });

  it('reopens terminals with their program pending, and drops what it does not trust', () => {
    const saved: SavedTabs = {
      tabs: [
        { kind: 'terminal', tab: { ...term('a'), resume: vim } },
        {
          kind: 'terminal',
          tab: {
            ...term('b'),
            resume: { argv: ['./evil', 'x'], first: false },
          },
        },
      ],
      active: 0,
    };
    const { tabs } = restoreTabs(saved);
    const [a, b] = tabs as TerminalTab[];
    expect(a?.resumePending).toEqual(vim);
    expect(a && 'resume' in a).toBe(false);
    expect(b?.resumePending).toBeUndefined();
  });
});

describe('terminals in the session host', () => {
  const id = '0123456789abcdef0123456789abcdef';

  it('saves the id of local terminals that run in the session host', () => {
    const tabs: Tab[] = [
      term('a', { protocol: 'local', hostId: null, hosted: id }),
      term('b', { protocol: 'local', hostId: null }),
      // Only local terminals run there.
      term('c', { hosted: id }),
    ];
    const saved = snapshot(tabs, 'a').tabs.map((t) => (t.kind === 'terminal' ? t.tab.hosted : 0));
    expect(saved).toEqual([id, undefined, undefined]);
  });

  it('reopens them to attach again, and drops ids it does not understand', () => {
    const local = { ...term('a'), protocol: 'local' as const, hostId: null };
    const saved: SavedTabs = {
      tabs: [
        { kind: 'terminal', tab: { ...local, resume: undefined, hosted: id } },
        { kind: 'terminal', tab: { ...local, resume: undefined, hosted: '../../etc' } },
        { kind: 'terminal', tab: { ...term('c'), resume: undefined, hosted: id } },
      ],
      active: 0,
    };
    const tabs = restoreTabs(saved).tabs as TerminalTab[];
    expect(tabs.map((t) => t.hosted)).toEqual([id, undefined, undefined]);
  });
});

describe('restoring containers', () => {
  const web = {
    runtime: 'kubernetes' as const,
    target: 'web-6d4-x2',
    label: 'web-6d4-x2',
    sudo: false,
    context: 'prod',
    namespace: 'shop',
    container: null,
    workload: { kind: 'Deployment', name: 'web' },
    user: null,
  };

  it('keeps the container of shells, logs and file explorers, never the session', () => {
    const tabs: Tab[] = [
      term('c', {
        protocol: 'container',
        hostId: null,
        title: 'web-6d4-x2',
        container: {
          place: { type: 'host', hostId: 'h1' },
          container: web,
          action: { type: 'shell', shell: null },
        },
      }),
      term('l', {
        protocol: 'container',
        hostId: null,
        container: { place: { type: 'local' }, container: web, action: { type: 'logs' } },
      }),
      {
        id: 'x',
        kind: 'explorer',
        title: 'web',
        place: {
          kind: 'container',
          place: { type: 'host', hostId: 'h1' },
          container: web,
          path: '/app',
        },
      },
    ];
    const snap = snapshot(tabs, 'c');
    expect(JSON.stringify(snap)).not.toContain('secret-session');
    const { tabs: restored } = restoreTabs(JSON.parse(JSON.stringify(snap)) as SavedTabs);
    const [shell, logs, files] = restored;
    expect(shell).toMatchObject({
      protocol: 'container',
      status: 'connecting',
      sessionId: null,
      container: {
        place: { type: 'host', hostId: 'h1' },
        container: web,
        action: { type: 'shell' },
      },
    });
    expect(logs).toMatchObject({
      container: { place: { type: 'local' }, action: { type: 'logs' } },
    });
    expect(files).toMatchObject({
      kind: 'explorer',
      place: { kind: 'container', container: web, path: '/app' },
    });
  });

  it('skips containers it does not understand', () => {
    const { tabs } = restoreTabs({
      tabs: [
        { kind: 'terminal', tab: { title: 'a', hostId: null, protocol: 'container' } },
        {
          kind: 'terminal',
          tab: {
            title: 'b',
            hostId: null,
            protocol: 'container',
            container: {
              place: { type: 'cloud' },
              container: web,
              action: { type: 'shell' },
            } as never,
          },
        },
        {
          kind: 'terminal',
          tab: {
            title: 'c',
            hostId: null,
            protocol: 'container',
            container: {
              place: { type: 'local' },
              container: web,
              action: { type: 'rm' },
            } as never,
          },
        },
        {
          kind: 'explorer',
          title: 'd',
          place: {
            kind: 'container',
            place: { type: 'local' },
            container: { runtime: 'lxc' },
          } as never,
        },
      ],
      active: null,
    });
    expect(tabs).toEqual([]);
  });
});

describe('restoring editor panes of splits', () => {
  it('saves their folder and files, and leaves out editors without any', () => {
    const local = { type: 'local' as const };
    const tabs: Tab[] = [
      {
        id: 'w',
        kind: 'workspace',
        title: 'W',
        layout: {
          type: 'split',
          direction: 'row',
          children: [leaf('t'), leaf('e'), leaf('empty')],
          sizes: [0.5, 0.25, 0.25],
        },
        panes: ['t', 'e', 'empty'],
        zoomed: null,
        broadcast: false,
        focused: 'e',
      },
      term('t', { workspace: 'w' }),
      {
        id: 'e',
        kind: 'editor',
        title: 'app.ts',
        root: { source: local, path: '/p' },
        workspace: 'w',
      },
      { id: 'empty', kind: 'editor', title: 'x', root: null, workspace: 'w' },
    ];
    const snap = snapshot(tabs, 'w', (tab) =>
      tab.id === 'e'
        ? {
            title: tab.title,
            root: tab.root,
            files: [{ source: local, path: '/p/app.ts' }],
            active: 0,
            preview: -1,
          }
        : null,
    );
    const saved = snap.tabs[0];
    expect(saved?.kind === 'workspace' && saved.panes).toEqual([
      expect.objectContaining({ title: 't' }),
      expect.objectContaining({ kind: 'editor', title: 'app.ts', active: 0 }),
    ]);

    const { tabs: restored, editors } = restoreTabs(snap);
    const ws = restored[0];
    const editor = restored.find((x) => x.kind === 'editor');
    expect(editor).toMatchObject({ title: 'app.ts', root: { path: '/p' }, workspace: ws?.id });
    expect(ws?.kind === 'workspace' && ws.panes).toHaveLength(2);
    expect(editors).toEqual([
      {
        id: editor?.id,
        saved: expect.objectContaining({ files: [{ source: local, path: '/p/app.ts' }] }),
      },
    ]);
  });
});

describe('pruning saved output', () => {
  beforeEach(() => {
    docs.clear();
    useApp.setState({ tabs: [] });
  });

  const saved = (...logs: string[]): SavedTabs => ({
    tabs: [
      { kind: 'terminal', tab: { title: 't', hostId: 'h', protocol: 'ssh', log: logs[0] } },
      {
        kind: 'workspace',
        title: 'w',
        panes: logs.slice(1).map((log) => ({ title: 'p', hostId: 'h', protocol: 'ssh', log })),
      },
    ],
    active: null,
  });

  it('deletes the output no tab shows and keeps that of the open and saved tabs', async () => {
    for (const id of ['open', 'reopened', 'saved', 'pane', 'closed', 'gone']) {
      docs.set(logDoc(id), { lines: [], cards: [] });
    }
    docs.set(OPEN_TABS_DOC, saved('saved', 'pane'));
    docs.set('editor', { theme: 'x' });
    // A terminal open now, and one reopened with the output of an earlier session.
    useApp.setState({ tabs: [term('open'), term('new', { log: 'reopened' })] });

    await pruneSavedLogs();

    expect([...docs.keys()].sort()).toEqual(
      [OPEN_TABS_DOC, 'editor', ...['open', 'pane', 'reopened', 'saved'].map(logDoc)].sort(),
    );
  });

  it('deletes all saved output when no tab will show it', async () => {
    docs.set(logDoc('a'), { lines: [], cards: [] });
    docs.set(logDoc('b'), { lines: [], cards: [] });

    await pruneSavedLogs();

    expect([...docs.keys()]).toEqual([]);
  });
});
