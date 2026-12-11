// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it } from 'vitest';

import type { RunTerminalRequest } from '@/lib/ipc';
import { VAULT_TAB, useApp, type TerminalTab } from '@/stores/app';

import {
  closeRunTerminal,
  openRunTerminal,
  runTerminalTab,
  splitSide,
  terminalOf,
} from './runTerminal';

function term(id: string, extra: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id,
    kind: 'terminal',
    title: id,
    hostId: null,
    protocol: 'local',
    sessionId: `s-${id}`,
    status: 'connected',
    unread: false,
    ...extra,
  };
}

function request(extra: Partial<RunTerminalRequest> = {}): RunTerminalRequest {
  return {
    requestId: 'r1',
    anchor: 's-a',
    hostId: null,
    split: null,
    label: null,
    cwd: null,
    focus: true,
    ...extra,
  };
}

const noHost = () => null;

describe('terminals tw run opens', () => {
  beforeEach(() => {
    useApp.setState({ tabs: [], activeTab: VAULT_TAB, closedTabs: [] });
  });

  it('maps split directions to sides', () => {
    expect(splitSide('right')).toBe('right');
    expect(splitSide('left')).toBe('left');
    expect(splitSide('up')).toBe('top');
    expect(splitSide('down')).toBe('bottom');
    expect(splitSide(null)).toBeNull();
    expect(splitSide('sideways')).toBeNull();
  });

  it('opens like its anchor, titled with the label and carrying the request', () => {
    const anchor = term('a', { hostId: 'h1', protocol: 'ssh', customTitle: true, title: 'Mine' });
    const tab = runTerminalTab(request({ label: ' build ' }), [anchor], noHost);
    expect(tab).toMatchObject({
      hostId: 'h1',
      protocol: 'ssh',
      title: 'build',
      customTitle: true,
      control: 'r1',
      sessionId: null,
    });
    expect(tab?.id).not.toBe('a');
    // Without a label it is a new terminal: the anchor's own name is not copied as custom.
    expect(runTerminalTab(request(), [anchor], noHost)?.customTitle).toBeUndefined();
  });

  it('starts a local shell in the requested folder', () => {
    const tab = runTerminalTab(request({ cwd: '/srv/app' }), [term('a')], noHost);
    expect(tab?.cwd).toBe('/srv/app');
  });

  it('opens nothing when the anchor closed or the host is unknown', () => {
    expect(runTerminalTab(request({ anchor: 's-gone' }), [term('a')], noHost)).toBeNull();
    expect(runTerminalTab(request({ anchor: null, hostId: 'h9' }), [], noHost)).toBeNull();
  });

  it('splits next to the anchor and focuses the new pane', () => {
    useApp.setState({ tabs: [term('a')], activeTab: 'a' });
    const req = request({ split: 'right' });
    const tab = runTerminalTab(req, useApp.getState().tabs, noHost);
    if (!tab) throw new Error('no tab');
    openRunTerminal(req, tab);
    const s = useApp.getState();
    const placed = s.tabs.find((t) => t.id === tab.id);
    expect(placed?.kind === 'terminal' && placed.workspace).toBeTruthy();
    const ws = s.tabs.find((t) => t.kind === 'workspace');
    expect(ws).toMatchObject({ focused: tab.id });
    expect(s.activeTab).toBe(ws?.id);
  });

  it('keeps the anchor focused with --no-focus', () => {
    useApp.setState({ tabs: [term('a'), term('b')], activeTab: 'a' });
    const req = request({ split: 'down', focus: false });
    const tab = runTerminalTab(req, useApp.getState().tabs, noHost);
    if (!tab) throw new Error('no tab');
    openRunTerminal(req, tab);
    const s = useApp.getState();
    const ws = s.tabs.find((t) => t.kind === 'workspace');
    expect(ws).toMatchObject({ focused: 'a' });
    expect(s.activeTab).toBe(ws?.id);

    // A new tab in the background: the active tab stays.
    useApp.setState({ activeTab: 'b' });
    const bg = request({ requestId: 'r2', anchor: 's-b', focus: false });
    const other = runTerminalTab(bg, useApp.getState().tabs, noHost);
    if (!other) throw new Error('no tab');
    openRunTerminal(bg, other);
    expect(useApp.getState().activeTab).toBe('b');
    expect(useApp.getState().tabs.some((t) => t.id === other.id)).toBe(true);
  });

  it('closes the tab or pane of a session', () => {
    useApp.setState({ tabs: [term('a'), term('b')], activeTab: 'a' });
    const req = request({ split: 'right' });
    const tab = runTerminalTab(req, useApp.getState().tabs, noHost);
    if (!tab) throw new Error('no tab');
    openRunTerminal(req, tab);
    useApp.getState().updateTab(tab.id, { sessionId: 's-new' });
    expect(closeRunTerminal('s-new')).toBe(true);
    expect(terminalOf(useApp.getState().tabs, 's-new')).toBeNull();
    // The split is a plain tab again.
    expect(useApp.getState().tabs.some((t) => t.kind === 'workspace')).toBe(false);
    expect(closeRunTerminal('s-b')).toBe(true);
    expect(useApp.getState().tabs.map((t) => t.id)).toEqual(['a']);
    expect(closeRunTerminal('s-none')).toBe(false);
  });
});
