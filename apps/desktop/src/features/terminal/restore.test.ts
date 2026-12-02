// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { Tab, TerminalTab } from '@/stores/app';

import { useShownDirs } from '../sftp/store';
import { leaf } from '../workspaces/paneTree';
import { restoreTabs, snapshot } from './restore';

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
        templateId: null,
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
        templateId: null,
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
        templateId: null,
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
