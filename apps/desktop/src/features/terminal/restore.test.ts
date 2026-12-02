// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { Tab, TerminalTab } from '@/stores/app';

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

  it('restores file explorer tabs with the places and folders of their panes', () => {
    const tabs: Tab[] = [
      {
        id: 'x',
        kind: 'explorer',
        title: 'web-1: app',
        left: { kind: 'remote', hostId: 'h1', path: '/srv/app' },
        right: { kind: 'local', path: null },
      },
      {
        id: 'y',
        kind: 'explorer',
        title: 'Downloads',
        customTitle: true,
        left: { kind: 'local', path: '/home/you/Downloads' },
        right: null,
      },
    ];
    const snap = snapshot(tabs, 'y');
    expect(snap.active).toBe(1);
    const { tabs: restored, active } = restoreTabs(snap);
    expect(restored).toHaveLength(2);
    const [x, y] = restored;
    expect(x).toMatchObject({
      kind: 'explorer',
      title: 'web-1: app',
      left: { kind: 'remote', hostId: 'h1', path: '/srv/app' },
      right: { kind: 'local', path: null },
    });
    expect(x?.id).not.toBe('x');
    expect(y).toMatchObject({ title: 'Downloads', customTitle: true, right: null });
    expect(active).toBe(y?.id);
  });

  it('skips saved explorer tabs it does not understand', () => {
    const { tabs } = restoreTabs({
      tabs: [
        { kind: 'explorer', title: 'x', left: { kind: 'ftp' } as never, right: null },
        {
          kind: 'explorer',
          title: 'y',
          left: { kind: 'local', path: 3 } as never,
          right: { kind: 'remote' } as never,
        },
      ],
      active: null,
    });
    expect(tabs).toEqual([
      expect.objectContaining({ title: 'y', left: { kind: 'local', path: null }, right: null }),
    ]);
  });
});
