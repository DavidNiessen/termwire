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
});
