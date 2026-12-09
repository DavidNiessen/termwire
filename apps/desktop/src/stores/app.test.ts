// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it } from 'vitest';

import { visibleTabs } from '@/features/terminal/tabActions';
import { gridLayout, leaf } from '@/features/workspaces/paneTree';

import {
  VAULT_TAB,
  clearTabs,
  clearedTab,
  cloneTerminal,
  setEditorReopener,
  useApp,
  type ExplorerTab,
  type TerminalTab,
  type WorkspaceTab,
} from './app';

/** The (first) split tab. */
function workspace(): WorkspaceTab {
  const ws = useApp.getState().tabs.find((t) => t.kind === 'workspace');
  if (ws?.kind !== 'workspace') throw new Error('no split tab');
  return ws;
}

/** Ids of the tabs in the tab bar. */
const visible = () => visibleTabs(useApp.getState().tabs).map((t) => t.id);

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

/** A new connection like terminal `from`, as a split adds it (see `paneFor`). */
function clone(from: string, id: string, cwd?: string): TerminalTab {
  const tab = useApp.getState().tabs.find((t) => t.id === from);
  if (tab?.kind !== 'terminal') throw new Error(`no terminal ${from}`);
  return cloneTerminal(tab, id, cwd);
}

function files(id: string, extra: Partial<ExplorerTab> = {}): ExplorerTab {
  return { id, kind: 'explorer', title: id, place: { kind: 'local', path: null }, ...extra };
}

describe('tab store', () => {
  beforeEach(() => {
    useApp.setState({ tabs: [], activeTab: VAULT_TAB, closedTabs: [], renaming: null });
  });

  it('keeps the same tabs when an update changes nothing', () => {
    const s = useApp.getState();
    s.openTab(term('a', { unread: true }));
    const before = useApp.getState().tabs;
    s.updateTab('a', { unread: true });
    s.updateTab('missing', { unread: false });
    expect(useApp.getState().tabs).toBe(before);
    s.updateTab('a', { unread: false });
    expect(useApp.getState().tabs).not.toBe(before);
    expect(useApp.getState().tabs[0]).toMatchObject({ unread: false });
  });

  it('reopens closed tabs newest first, as new connections', () => {
    const s = useApp.getState();
    s.openTab(term('a'));
    s.openTab(term('b', { cwd: '/srv' }));
    s.closeTab('b');
    s.closeTab('a');
    expect(useApp.getState().tabs).toEqual([]);
    expect(useApp.getState().activeTab).toBe(VAULT_TAB);
    expect(useApp.getState().reopenClosed()).toBe(true);
    let tabs = useApp.getState().tabs;
    expect(tabs[0]?.title).toBe('a');
    expect(tabs[0]?.id).not.toBe('a');
    expect(tabs[0]?.kind === 'terminal' && tabs[0].status).toBe('connecting');
    expect(useApp.getState().reopenClosed()).toBe(true);
    tabs = useApp.getState().tabs;
    expect(tabs[1]?.kind === 'terminal' && tabs[1].cwd).toBe('/srv');
    expect(useApp.getState().reopenClosed()).toBe(false);
  });

  it('activates the tab to the left when the active tab closes', () => {
    const s = useApp.getState();
    s.openTab(term('a'));
    s.openTab(term('b'));
    s.openTab(term('c'));
    s.activate('b');
    s.closeTab('b');
    expect(useApp.getState().activeTab).toBe('a');
    s.activate('a');
    s.closeTab('a');
    expect(useApp.getState().activeTab).toBe('c');
  });

  it('closes a workspace with its panes', () => {
    const s = useApp.getState();
    s.openTab(term('p1', { workspace: 'w' }));
    s.openTab(term('p2', { workspace: 'w' }));
    s.openTab({
      id: 'w',
      kind: 'workspace',
      title: 'W',
      layout: gridLayout(['p1', 'p2']) ?? leaf('p1'),
      panes: ['p1', 'p2'],
      zoomed: null,
      broadcast: false,
      focused: 'p1',
    });
    s.closeTab('w');
    expect(useApp.getState().tabs).toEqual([]);
    // Workspace panes are not offered for reopening one by one.
    expect(useApp.getState().closedTabs).toEqual([]);
  });

  it('duplicates next to the original and renames', () => {
    const s = useApp.getState();
    s.openTab(term('a'));
    s.openTab(term('b'));
    s.duplicateTab('a', 'a2', '/tmp');
    const tabs = useApp.getState().tabs;
    expect(tabs.map((t) => t.id)).toEqual(['a', 'a2', 'b']);
    expect(useApp.getState().activeTab).toBe('a2');
    s.renameTab('a2', '  logs  ');
    const renamed = useApp.getState().tabs[1];
    expect(renamed?.title).toBe('logs');
    expect(renamed?.kind === 'terminal' && renamed.customTitle).toBe(true);
    s.renameTab('a2', '');
    const reset = useApp.getState().tabs[1];
    expect(reset?.kind === 'terminal' && reset.customTitle).toBe(false);
  });

  it('closes other tabs and tabs to the right', () => {
    const s = useApp.getState();
    for (const id of ['a', 'b', 'c', 'd']) s.openTab(term(id));
    s.closeToRight('b');
    expect(useApp.getState().tabs.map((t) => t.id)).toEqual(['a', 'b']);
    s.closeOthers('b');
    expect(useApp.getState().tabs.map((t) => t.id)).toEqual(['b']);
    expect(useApp.getState().activeTab).toBe('b');
  });

  it('splits a tab into panes and turns back into a tab', () => {
    const s = useApp.getState();
    s.openTab(term('a', { hostId: 'h', protocol: 'ssh' }));
    s.openTab(term('b'));
    expect(s.splitPane('a', 'right', clone('a', 'a2', '/srv'), 'w')).toBe('a2');
    let st = useApp.getState();
    expect(st.activeTab).toBe('w');
    // The split takes the tab's place; panes are hidden from the tab bar.
    expect(st.tabs.map((t) => t.id)).toEqual(['w', 'a', 'b', 'a2']);
    let ws = workspace();
    expect(ws.panes).toEqual(['a', 'a2']);
    expect(ws.layout).toMatchObject({ type: 'split', direction: 'row' });
    expect(ws.focused).toBe('a2');
    // The new pane is a new connection like the source pane.
    expect(st.tabs.find((t) => t.id === 'a2')).toMatchObject({
      hostId: 'h',
      protocol: 'ssh',
      cwd: '/srv',
      workspace: 'w',
      sessionId: null,
    });
    // Splitting the split tab splits its focused pane, here downwards.
    s.splitPane('w', 'bottom', clone('a2', 'a3'), 'unused');
    ws = workspace();
    expect(ws.panes).toEqual(['a', 'a2', 'a3']);
    expect(ws.layout).toEqual({
      type: 'split',
      direction: 'row',
      sizes: [0.5, 0.5],
      children: [
        leaf('a'),
        {
          type: 'split',
          direction: 'column',
          sizes: [0.5, 0.5],
          children: [leaf('a2'), leaf('a3')],
        },
      ],
    });
    s.cyclePane('w', 1);
    expect(workspace().focused).toBe('a');
    // Focus moves by geometry.
    expect(s.focusDirection('w', 'right')).toBe(true);
    expect(workspace().focused).toBe('a2');
    expect(s.focusDirection('w', 'down')).toBe(true);
    expect(workspace().focused).toBe('a3');
    expect(s.focusDirection('w', 'down')).toBe(false);
    // Closing the focused pane focuses its sibling.
    s.closePane('w', 'a3');
    expect(workspace().focused).toBe('a2');
    s.closePane('w', 'a');
    st = useApp.getState();
    expect(st.tabs.map((t) => t.id)).toEqual(['a2', 'b']);
    const back = st.tabs[0];
    expect(back?.kind === 'terminal' && back.workspace).toBeUndefined();
    expect(st.activeTab).toBe('a2');
    expect(st.closedTabs.map((t) => t.title)).toEqual(['a', 'a']);
  });

  it('resizes and maximizes panes', () => {
    const s = useApp.getState();
    s.openTab(term('a'));
    s.splitPane('a', 'right', clone('a', 'b'), 'w');
    s.focusPane('w', 'a');
    s.resizeFocused('w', 'right', 0.1);
    const { layout } = workspace();
    expect(layout.type === 'split' && layout.sizes.map((x) => x.toFixed(2))).toEqual([
      '0.60',
      '0.40',
    ]);
    s.toggleZoom('w');
    expect(workspace().zoomed).toBe('a');
    // Moving focus out of a maximized pane restores the split.
    s.focusDirection('w', 'right');
    expect(workspace()).toMatchObject({ zoomed: null, focused: 'b' });
  });

  it('drops tabs and panes onto panes, and panes onto the tab bar', () => {
    const s = useApp.getState();
    s.openTab(term('a'));
    s.openTab(term('b'));
    s.openTab(term('c'));
    // A tab dropped on the right edge of a plain tab splits it.
    s.activate('a');
    s.dropOnPane('b', 'a', 'a', 'right', 'w');
    expect(useApp.getState().activeTab).toBe('w');
    expect(visible()).toEqual(['w', 'c']);
    expect(workspace().panes).toEqual(['a', 'b']);
    expect(workspace().focused).toBe('b');
    // The centre swaps: `c` takes `a`'s place, `a` becomes a tab where `c` was.
    s.dropOnPane('c', 'w', 'a', 'center', 'unused');
    expect(workspace().panes).toEqual(['c', 'b']);
    expect(visible()).toEqual(['w', 'a']);
    // Panes rearrange within the split.
    s.dropOnPane('b', 'w', 'c', 'top', 'unused');
    expect(workspace().layout).toEqual({
      type: 'split',
      direction: 'column',
      sizes: [0.5, 0.5],
      children: [leaf('b'), leaf('c')],
    });
    // A pane dragged to the tab bar becomes a tab; a split left with one pane a plain tab.
    s.detachPane('w', 'b', 'a');
    const st = useApp.getState();
    expect(visible()).toEqual(['c', 'b', 'a']);
    expect(st.activeTab).toBe('b');
    expect(st.tabs.some((t) => t.kind === 'workspace')).toBe(false);
    // Reordering tabs.
    s.placeTab('a', 'c');
    expect(visible()).toEqual(['a', 'c', 'b']);
    s.placeTab('a', null);
    expect(visible()).toEqual(['c', 'b', 'a']);
  });

  it('moves a whole split into another one', () => {
    const s = useApp.getState();
    s.openTab(term('a'));
    s.splitPane('a', 'right', clone('a', 'a2'), 'w1');
    s.openTab(term('b'));
    s.splitPane('b', 'bottom', clone('b', 'b2'), 'w2');
    s.activate('w1');
    s.dropOnPane('w2', 'w1', 'a2', 'right', 'unused');
    expect(visible()).toEqual(['w1']);
    expect(workspace().panes).toEqual(['a', 'a2', 'b', 'b2']);
    const terminals = useApp.getState().tabs.filter((t) => t.kind === 'terminal');
    expect(terminals.every((t) => t.workspace === 'w1')).toBe(true);
    // Not onto itself.
    s.dropOnPane('w1', 'w1', 'a', 'left', 'unused');
    expect(workspace().panes).toEqual(['a', 'a2', 'b', 'b2']);
  });

  it('splits terminals and file explorers alike, and mixes them', () => {
    const s = useApp.getState();
    s.openTab(files('f', { place: { kind: 'remote', hostId: 'h', path: '/srv' } }));
    s.openTab(term('t'));
    // A file explorer tab splits like a terminal tab: with a terminal beside it…
    expect(s.splitPane('f', 'right', term('ft'), 'w')).toBe('ft');
    expect(visible()).toEqual(['w', 't']);
    expect(workspace()).toMatchObject({ panes: ['f', 'ft'], focused: 'ft' });
    // …and another file explorer below it.
    s.splitPane('f', 'bottom', files('f2'), 'unused');
    expect(workspace().panes).toEqual(['f', 'f2', 'ft']);
    const tabs = useApp.getState().tabs;
    expect(tabs.find((t) => t.id === 'f2')).toMatchObject({ kind: 'explorer', workspace: 'w' });
    // A file explorer pane moves to a tab of its own and back onto a terminal's edge.
    s.detachPane('w', 'f2', null);
    expect(visible()).toEqual(['w', 't', 'f2']);
    s.activate('t');
    s.dropOnPane('f2', 't', 't', 'left', 'w2');
    expect(visible()).toEqual(['w', 'w2']);
    const w2 = useApp.getState().tabs.find((t) => t.id === 'w2');
    expect(w2?.kind === 'workspace' && w2.panes).toEqual(['f2', 't']);
    // A whole mixed split goes into another one.
    s.dropOnPane('w2', 'w', 'ft', 'right', 'unused');
    expect(visible()).toEqual(['w']);
    expect(workspace().panes).toEqual(['f', 'ft', 'f2', 't']);
    // Closing panes remembers file explorers too; the last one turns back into its own tab.
    s.closePane('w', 'f2');
    s.closePane('w', 't');
    s.closePane('w', 'ft');
    const st = useApp.getState();
    expect(visible()).toEqual(['f']);
    expect(st.tabs.find((t) => t.id === 'f')).toMatchObject({
      kind: 'explorer',
      workspace: undefined,
    });
    expect(st.activeTab).toBe('f');
    expect(st.closedTabs.map((t) => t.id)).toEqual(['f2', 't', 'ft']);
    expect(s.reopenClosed()).toBe(true);
    expect(useApp.getState().tabs.at(-1)).toMatchObject({ kind: 'terminal', title: 'ft' });
    expect(s.reopenClosed()).toBe(true);
    expect(s.reopenClosed()).toBe(true);
    expect(useApp.getState().tabs.at(-1)).toMatchObject({
      kind: 'explorer',
      title: 'f2',
      workspace: undefined,
    });
  });

  it('closes a split with its file explorer panes', () => {
    const s = useApp.getState();
    s.openTab(files('f'));
    s.splitPane('f', 'right', files('g'), 'w');
    s.openTab(term('t'));
    s.closeTab('w');
    expect(useApp.getState().tabs.map((t) => t.id)).toEqual(['t']);
    // Panes of a split are not remembered as tabs of their own.
    expect(useApp.getState().closedTabs).toEqual([]);
  });

  it('splits editors like terminals and file explorers, and collapses back', () => {
    const s = useApp.getState();
    const editor = (id: string) => ({ id, kind: 'editor' as const, title: id, root: null });
    s.openTab(term('t'));
    // A file opened beside the terminal: an editor pane on its right.
    s.splitPane('t', 'right', editor('e'), 'w');
    expect(visible()).toEqual(['w']);
    expect(workspace().panes).toEqual(['t', 'e']);
    expect(workspace().focused).toBe('e');
    // An editor tab dropped on a pane edge joins the split; out again onto the tab bar.
    s.openTab(editor('e2'));
    s.dropOnPane('e2', 'w', 't', 'bottom', 'x');
    expect(workspace().panes).toEqual(['t', 'e2', 'e']);
    s.detachPane('w', 'e2', null);
    expect(visible()).toEqual(['w', 'e2']);
    // Closing the editor pane leaves the terminal as a tab of its own.
    s.closePane('w', 'e');
    expect(visible()).toEqual(['t', 'e2']);
  });

  it('reopens a closed editor with the files it showed', () => {
    const s = useApp.getState();
    const opened: { id: string; files: string[] }[] = [];
    setEditorReopener((id, closed) =>
      opened.push({ id, files: (closed.files ?? []).map((f) => f.path) }),
    );
    s.openTab({ id: 'e', kind: 'editor', title: 'app.ts', root: null });
    s.closeTab('e');
    // The editor fills in the files as it lets go of them.
    useApp.setState((st) => ({
      closedTabs: st.closedTabs.map((c) =>
        c.kind === 'editor' ? { ...c, files: [{ source: { type: 'local' }, path: '/a' }] } : c,
      ),
    }));
    expect(s.reopenClosed()).toBe(true);
    const tab = useApp.getState().tabs[0];
    expect(tab).toMatchObject({ kind: 'editor', title: 'app.ts' });
    expect(tab && 'files' in tab).toBe(false);
    expect(opened).toEqual([{ id: tab?.id, files: ['/a'] }]);
  });

  it('clears finished activity when a tab is shown, but not a running command', () => {
    const s = useApp.getState();
    s.openTab(term('a', { activity: 'failed' }));
    s.openTab(term('b', { activity: 'running' }));
    s.activate('a');
    s.activate('b');
    const [a, b] = useApp.getState().tabs;
    expect(a?.kind === 'terminal' && a.activity).toBeUndefined();
    expect(b?.kind === 'terminal' && b.activity).toBe('running');
  });
});

describe('clearing the tabs', () => {
  it('tells the tabs it took away from those closed before', () => {
    useApp.setState({ tabs: [term('a'), term('b')], activeTab: 'a' });
    useApp.getState().closeTab('b');
    clearTabs();
    expect(useApp.getState().tabs).toEqual([]);
    expect(clearedTab('a')).toBe(true);
    expect(clearedTab('b')).toBe(false);

    // Only the last time counts: a tab opened since and closed was closed.
    useApp.setState({ tabs: [term('c')] });
    clearTabs();
    expect(clearedTab('a')).toBe(false);
    expect(clearedTab('c')).toBe(true);
  });
});
