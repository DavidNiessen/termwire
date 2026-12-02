// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it } from 'vitest';

import { useApp, type ExplorerTab } from '@/stores/app';

import {
  closeSplit,
  explorerTab,
  explorerTitle,
  LOCAL,
  openExplorer,
  paneOf,
  revealInExplorer,
  setPane,
  splitPlace,
  splitTab,
} from './store';

const host = { kind: 'remote', hostId: 'h1', path: null } as const;
const explorers = () =>
  useApp.getState().tabs.filter((t): t is ExplorerTab => t.kind === 'explorer');

describe('file explorer tabs', () => {
  beforeEach(() => {
    useApp.setState({ tabs: [], activeTab: 'vault', closedTabs: [] });
  });

  it('opens as many tabs as asked, each with its own panes', () => {
    const a = openExplorer(LOCAL);
    const b = openExplorer(host);
    expect(a).not.toBe(b);
    expect(useApp.getState().activeTab).toBe(b);
    setPane(a, 'left', { kind: 'local', path: '/home/you/Documents' });
    expect(paneOf(a, 'left')).toEqual({ kind: 'local', path: '/home/you/Documents' });
    expect(paneOf(b, 'left')).toEqual(host);
    expect(paneOf(a, 'right')).toBeNull();
    expect(paneOf('nope', 'left')).toBeNull();
  });

  it('splits beside a host to this device, elsewhere to the home folder of the same place', () => {
    expect(splitPlace(host)).toEqual(LOCAL);
    expect(splitPlace({ kind: 'local', path: '/tmp' })).toEqual(LOCAL);
    expect(splitPlace({ kind: 'remote', hostId: 'h1', path: '/srv' })).toEqual(LOCAL);

    const id = openExplorer({ kind: 'local', path: '/tmp' });
    splitTab(id);
    expect(paneOf(id, 'right')).toEqual(LOCAL);
    // Splitting again keeps the panes as they are.
    setPane(id, 'right', host);
    splitTab(id);
    expect(paneOf(id, 'right')).toEqual(host);
  });

  it('closes either pane of a split; the other one fills the tab', () => {
    const id = openExplorer(host);
    splitTab(id);
    closeSplit(id, 'right');
    expect(explorers()[0]).toMatchObject({ left: host, right: null });
    splitTab(id);
    closeSplit(id, 'left');
    expect(explorers()[0]).toMatchObject({ left: LOCAL, right: null });
  });

  it('shows a folder in a tab on that place, or opens one', () => {
    const local = openExplorer(LOCAL);
    const remote = openExplorer(host);
    splitTab(remote); // this device on the right
    useApp.getState().activate(local);
    // The active tab shows this device: its pane moves there.
    expect(revealInExplorer({ kind: 'local', path: '/etc' })).toBe(local);
    expect(paneOf(local, 'left')).toEqual({ kind: 'local', path: '/etc' });
    // The host is shown in another tab: that one is used and activated.
    expect(revealInExplorer({ ...host, path: '/srv/app' })).toBe(remote);
    expect(useApp.getState().activeTab).toBe(remote);
    expect(paneOf(remote, 'left')).toEqual({ ...host, path: '/srv/app' });
    // The active tab shows this device in its right pane.
    expect(revealInExplorer({ kind: 'local', path: '/var' })).toBe(remote);
    expect(paneOf(remote, 'right')).toEqual({ kind: 'local', path: '/var' });
    // No tab shows another host yet.
    const other = revealInExplorer({ kind: 'remote', hostId: 'h2', path: '/x' });
    expect(explorers()).toHaveLength(3);
    expect(paneOf(other, 'left')).toEqual({ kind: 'remote', hostId: 'h2', path: '/x' });
  });

  it('names the tab after the place and folder', () => {
    expect(explorerTitle('web-1', null)).toBe('web-1');
    expect(explorerTitle('web-1', '/srv/app/')).toBe('web-1: app');
    expect(explorerTitle('This device', 'C:\\Users\\you')).toBe('This device: you');
    expect(explorerTitle('web-1', '/')).toBe('web-1: /');
  });

  it('reopens a closed tab with its panes and keeps renamed titles', () => {
    const tab = explorerTab({ kind: 'local', path: '/tmp' }, 'This device: tmp', host);
    useApp.getState().openTab(tab);
    useApp.getState().renameTab(tab.id, 'Scratch');
    expect(explorers()[0]).toMatchObject({ title: 'Scratch', customTitle: true });
    useApp.getState().closeTab(tab.id);
    expect(explorers()).toHaveLength(0);
    expect(useApp.getState().reopenClosed()).toBe(true);
    const back = explorers()[0];
    expect(back).toMatchObject({
      title: 'Scratch',
      customTitle: true,
      left: { kind: 'local', path: '/tmp' },
      right: host,
    });
    expect(back?.id).not.toBe(tab.id);
    expect(useApp.getState().activeTab).toBe(back?.id);
    // An empty name lets the title follow the folder again.
    useApp.getState().renameTab(back?.id ?? '', '');
    expect(explorers()[0]?.customTitle).toBe(false);
  });
});
