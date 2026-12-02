// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it } from 'vitest';

import type { Host } from '@/lib/ipc';
import { VAULT_TAB, useApp, type ExplorerTab, type Tab, type TerminalTab } from '@/stores/app';

import { setShownDir, useShownDirs } from '../sftp/store';
import { useTerminalCwd } from '../terminal/cwdStore';
import { paneFor } from '../terminal/tabActions';
import { newWorkspace } from './paneOps';
import { splitTerminal } from './paneFocus';
import { gridLayout, leaf } from './paneTree';
import { tabsForTemplate, templateFor } from './templates';

function term(id: string, extra: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id,
    kind: 'terminal',
    title: id,
    hostId: null,
    protocol: 'local',
    sessionId: null,
    status: 'connected',
    unread: false,
    ...extra,
  };
}

function files(id: string, extra: Partial<ExplorerTab> = {}): ExplorerTab {
  return { id, kind: 'explorer', title: id, place: { kind: 'local', path: null }, ...extra };
}

/** Split tab `w` of `panes` in a grid, with the panes marked as its own. */
function split(panes: (TerminalTab | ExplorerTab)[]): Tab[] {
  const ws = newWorkspace('w', 'Mixed', gridLayout(panes.map((p) => p.id)) ?? leaf(''));
  return [ws, ...panes.map((p) => ({ ...p, workspace: 'w' }))];
}

describe('splitting with the other kind of pane', () => {
  beforeEach(() => {
    useApp.setState({ tabs: [], activeTab: VAULT_TAB, closedTabs: [] });
    useShownDirs.setState({ dirs: {} });
    useTerminalCwd.setState({ byTab: {} });
  });

  it('opens a file explorer at the folder and machine of a terminal', () => {
    const local = term('l', { cwd: '/home/you/Projects' });
    expect(paneFor(local, 'explorer')).toMatchObject({
      kind: 'explorer',
      place: { kind: 'local', path: '/home/you/Projects' },
    });
    // The folder the shell reported wins over the one it started in.
    useTerminalCwd.setState({ byTab: { s: '/srv/app' } });
    const ssh = term('s', { protocol: 'ssh', hostId: 'h1' });
    expect(paneFor(ssh, 'explorer')).toMatchObject({
      place: { kind: 'remote', hostId: 'h1', path: '/srv/app' },
    });
    // Without a saved host (quick connections, serial…): this device.
    expect(paneFor(term('q', { protocol: 'ssh' }), 'explorer')).toMatchObject({
      place: { kind: 'local', path: null },
    });
  });

  it('opens a terminal in the folder a file explorer shows', () => {
    const remote = files('r', { place: { kind: 'remote', hostId: 'h1', path: null } });
    useApp.setState({ tabs: [remote] });
    setShownDir('r', remote.place, '/home/deploy');
    expect(paneFor(remote, 'terminal')).toMatchObject({
      kind: 'terminal',
      hostId: 'h1',
      protocol: 'ssh',
      initialInput: "cd '/home/deploy'\n",
    });
    const local = files('l', { place: { kind: 'local', path: '/tmp' } });
    expect(paneFor(local, 'terminal')).toMatchObject({
      kind: 'terminal',
      protocol: 'local',
      cwd: '/tmp',
    });
  });

  it('splits a pane with one like it by default', () => {
    const remote = files('r', { place: { kind: 'remote', hostId: 'h1', path: '/srv' } });
    // Beside a host: this device, to copy between them.
    expect(paneFor(remote)).toMatchObject({
      kind: 'explorer',
      place: { kind: 'local', path: null },
    });
    expect(paneFor(term('t', { protocol: 'ssh', hostId: 'h1' }))).toMatchObject({
      kind: 'terminal',
      hostId: 'h1',
      status: 'connecting',
    });
  });

  it('lets the side panel follow the terminal of a split last focused', () => {
    const tabs = split([term('a'), files('f'), term('b')]);
    useApp.setState({ tabs });
    const ws = () => {
      const w = useApp.getState().tabs.find((t) => t.id === 'w');
      if (w?.kind !== 'workspace') throw new Error('no split');
      return w;
    };
    // Never focused yet: the first terminal.
    useApp.getState().focusPane('w', 'f');
    expect(splitTerminal(ws(), useApp.getState().tabs)?.id).toBe('a');
    useApp.getState().focusPane('w', 'b');
    expect(splitTerminal(ws(), useApp.getState().tabs)?.id).toBe('b');
    useApp.getState().focusPane('w', 'f');
    expect(splitTerminal(ws(), useApp.getState().tabs)?.id).toBe('b');
    // A split of file explorers only has none.
    const only = split([files('x'), files('y')]);
    const w = only[0];
    expect(w?.kind === 'workspace' && splitTerminal(w, only)).toBeNull();
  });
});

describe('workspace templates with file explorers', () => {
  const hosts = [{ id: 'h1', label: 'web-1', address: 'web-1' }] as Host[];

  it('saves file explorer panes with their place and folder and opens them again', () => {
    const tabs = split([
      term('t', { cwd: '/srv' }),
      files('f', {
        place: { kind: 'remote', hostId: 'h1', path: null },
        title: 'Logs',
        customTitle: true,
      }),
      files('g', { place: { kind: 'local', path: '/tmp' } }),
    ]);
    const ws = tabs[0];
    if (ws?.kind !== 'workspace') throw new Error('no split');
    const template = templateFor(
      ws,
      tabs,
      (t) => t.cwd,
      (t) => (t.id === 'f' ? '/var/log' : t.place.path),
    );
    expect(template.panes).toEqual([
      { host: null, title: null, cwd: '/srv', command: null, kind: 'terminal' },
      { host: 'h1', title: 'Logs', cwd: '/var/log', command: null, kind: 'explorer' },
      { host: null, title: null, cwd: '/tmp', command: null, kind: 'explorer' },
    ]);

    const opened = tabsForTemplate(template, hosts, true);
    expect(opened?.tabs.map((t) => t.kind)).toEqual([
      'workspace',
      'terminal',
      'explorer',
      'explorer',
    ]);
    const [, , f, g] = opened?.tabs ?? [];
    expect(f).toMatchObject({
      place: { kind: 'remote', hostId: 'h1', path: '/var/log' },
      title: 'Logs',
      customTitle: true,
      workspace: opened?.active,
    });
    expect(g).toMatchObject({ place: { kind: 'local', path: '/tmp' } });
    expect(g?.kind === 'explorer' && g.customTitle).toBeFalsy();

    // Without the host and local terminals (a phone): the file explorer on this device alone.
    const phone = tabsForTemplate(template, [], false);
    expect(phone?.tabs).toEqual([
      expect.objectContaining({ kind: 'explorer', place: { kind: 'local', path: '/tmp' } }),
    ]);
  });
});
