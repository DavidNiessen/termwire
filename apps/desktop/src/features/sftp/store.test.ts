// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it } from 'vitest';

import { gridLayout, leaf } from '@/features/workspaces/paneTree';
import { newWorkspace } from '@/features/workspaces/paneOps';
import { useApp, type ExplorerTab, type WorkspaceTab } from '@/stores/app';

import {
  dirOn,
  explorerTab,
  explorerTitle,
  LOCAL,
  openExplorer,
  paneOf,
  revealInExplorer,
  setPlace,
  setShownDir,
  shownDir,
  siblingExplorers,
  splitPlace,
  useShownDirs,
} from './store';

const host = { kind: 'remote', hostId: 'h1', path: null } as const;
const explorers = () =>
  useApp.getState().tabs.filter((t): t is ExplorerTab => t.kind === 'explorer');

/** Adds split tab `wsId` of the file explorers `panes` to the tab list. */
function split(wsId: string, panes: ExplorerTab[]): WorkspaceTab {
  const ws = newWorkspace(wsId, 'Split', gridLayout(panes.map((p) => p.id)) ?? leaf(''));
  useApp.setState((s) => ({
    tabs: [...s.tabs, ws, ...panes.map((p) => ({ ...p, workspace: wsId }))],
  }));
  return ws;
}

describe('file explorers', () => {
  beforeEach(() => {
    useApp.setState({ tabs: [], activeTab: 'vault', closedTabs: [] });
    useShownDirs.setState({ dirs: {} });
  });

  it('opens as many tabs as asked, each with its own place', () => {
    const a = openExplorer(LOCAL);
    const b = openExplorer(host);
    expect(a).not.toBe(b);
    expect(useApp.getState().activeTab).toBe(b);
    setPlace(a, { kind: 'local', path: '/home/you/Documents' });
    expect(paneOf(a)).toEqual({ kind: 'local', path: '/home/you/Documents' });
    expect(paneOf(b)).toEqual(host);
    expect(paneOf('nope')).toBeNull();
  });

  it('splits beside a host to this device, elsewhere to the home folder of the same place', () => {
    expect(splitPlace(host)).toEqual(LOCAL);
    expect(splitPlace({ kind: 'local', path: '/tmp' })).toEqual(LOCAL);
    expect(splitPlace({ kind: 'remote', hostId: 'h1', path: '/srv' })).toEqual(LOCAL);
  });

  it('knows the folder each explorer shows, on its own place only', () => {
    const id = openExplorer(LOCAL);
    expect(shownDir(id)).toBeNull();
    setShownDir(id, LOCAL, '/home/you');
    expect(shownDir(id)).toBe('/home/you');
    // Another place: its home folder is not known yet.
    setPlace(id, host);
    expect(shownDir(id)).toBeNull();
    // A folder asked for is shown.
    setPlace(id, { ...host, path: '/srv' });
    expect(shownDir(id)).toBe('/srv');
    expect(dirOn(LOCAL, { place: 'local', path: '/root' })).toBe('/root');
    expect(dirOn(LOCAL, { place: 'h1', path: '/root' })).toBeNull();
    expect(shownDir('nope')).toBeNull();
  });

  it('lists the other file explorers of a split as copy targets', () => {
    const a = explorerTab(LOCAL);
    const b = explorerTab(host);
    const c = explorerTab({ kind: 'remote', hostId: 'h2', path: '/x' });
    split('ws', [a, b, c]);
    expect(siblingExplorers(a.id).map((t) => t.id)).toEqual([b.id, c.id]);
    expect(siblingExplorers(c.id).map((t) => t.id)).toEqual([a.id, b.id]);
    // A tab of its own has none.
    expect(siblingExplorers(openExplorer(LOCAL))).toEqual([]);
  });

  it('shows a folder in an explorer on that place, or opens one', () => {
    const local = openExplorer(LOCAL);
    const remote = openExplorer(host);
    useApp.getState().activate(local);
    // The active tab shows this device: it moves there.
    expect(revealInExplorer({ kind: 'local', path: '/etc' })).toBe(local);
    expect(paneOf(local)).toEqual({ kind: 'local', path: '/etc' });
    // The host is shown in another tab: that one is used and activated.
    expect(revealInExplorer({ ...host, path: '/srv/app' })).toBe(remote);
    expect(useApp.getState().activeTab).toBe(remote);
    expect(paneOf(remote)).toEqual({ ...host, path: '/srv/app' });
    // No tab shows another host yet.
    const other = revealInExplorer({ kind: 'remote', hostId: 'h2', path: '/x' });
    expect(explorers()).toHaveLength(3);
    expect(paneOf(other)).toEqual({ kind: 'remote', hostId: 'h2', path: '/x' });
  });

  it('reveals in a pane of a split, focusing that pane', () => {
    openExplorer(LOCAL);
    const a = explorerTab(host);
    const b = explorerTab(LOCAL);
    split('ws', [a, b]);
    useApp.getState().activate('ws');
    useApp.getState().focusPane('ws', a.id);
    // The split in view has a pane on this device: that one, not the other tab.
    expect(revealInExplorer({ kind: 'local', path: '/var' })).toBe(b.id);
    expect(paneOf(b.id)).toEqual({ kind: 'local', path: '/var' });
    const ws = useApp.getState().tabs.find((t) => t.id === 'ws');
    expect(ws?.kind === 'workspace' && ws.focused).toBe(b.id);
    expect(useApp.getState().activeTab).toBe('ws');
  });

  it('names the explorer after the place and folder', () => {
    expect(explorerTitle('web-1', null)).toBe('web-1');
    expect(explorerTitle('web-1', '/srv/app/')).toBe('web-1: app');
    expect(explorerTitle('This device', 'C:\\Users\\you')).toBe('This device: you');
    expect(explorerTitle('web-1', '/')).toBe('web-1: /');
  });

  it('reopens a closed tab with its place and keeps renamed titles', () => {
    const tab = explorerTab({ kind: 'local', path: '/tmp' }, 'This device: tmp');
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
      place: { kind: 'local', path: '/tmp' },
    });
    expect(back?.id).not.toBe(tab.id);
    expect(useApp.getState().activeTab).toBe(back?.id);
    // An empty name lets the title follow the folder again.
    useApp.getState().renameTab(back?.id ?? '', '');
    expect(explorers()[0]?.customTitle).toBe(false);
  });
});
