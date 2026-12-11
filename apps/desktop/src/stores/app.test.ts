// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it } from 'vitest';

import { visibleTabs } from '@/features/terminal/tabActions';
import { MAX_PANES, gridLayout, leaf, type PaneNode } from '@/features/workspaces/paneTree';

import {
  VAULT_TAB,
  clearTabs,
  clearedTab,
  cloneTerminal,
  closedKey,
  closedTitle,
  MAX_CLOSED,
  rememberEditorFiles,
  setCloseRecorder,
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

/** The title of tab `id`. */
const title = (id: string) => useApp.getState().tabs.find((t) => t.id === id)?.title;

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
    // The split is remembered whole, not its panes one by one.
    expect(useApp.getState().closedTabs.map((c) => [c.kind, closedKey(c)])).toEqual([
      ['split', 'w'],
    ]);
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
    expect(st.closedTabs.map((c) => [c.kind, closedTitle(c)])).toEqual([
      ['pane', 'a'],
      ['pane', 'a'],
    ]);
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
    expect(st.closedTabs.map(closedKey)).toEqual(['f2', 't', 'ft']);
    // They come back into the split, which forms again around the file explorer left.
    expect(s.reopenClosed()).toBe(true);
    expect(visible()).toHaveLength(1);
    expect(useApp.getState().tabs.at(-1)).toMatchObject({ kind: 'terminal', title: 'ft' });
    expect(s.reopenClosed()).toBe(true);
    expect(s.reopenClosed()).toBe(true);
    expect(useApp.getState().tabs.at(-1)).toMatchObject({ kind: 'explorer', title: 'f2' });
    expect(workspace().panes.map(title)).toEqual(['f', 'ft', 'f2', 't']);
    expect(visible()).toEqual([workspace().id]);
  });

  it('closes a split with its file explorer panes', () => {
    const s = useApp.getState();
    s.openTab(files('f'));
    s.splitPane('f', 'right', files('g'), 'w');
    s.openTab(term('t'));
    s.closeTab('w');
    expect(useApp.getState().tabs.map((t) => t.id)).toEqual(['t']);
    // Panes of a split are not remembered as tabs of their own, but with their split.
    expect(useApp.getState().closedTabs.map((c) => c.kind)).toEqual(['split']);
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
    rememberEditorFiles('e', [{ source: { type: 'local' }, path: '/a' }], 0);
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

describe('reopening closed tabs, panes and splits', () => {
  beforeEach(() => {
    // (Also forgets which ids reopened items took.)
    clearTabs();
    useApp.setState({ renaming: null });
    setCloseRecorder((tab) => tab);
    setEditorReopener(() => undefined);
  });

  /** The tab or pane with title `t`. */
  const byTitle = (t: string) => {
    const tab = useApp.getState().tabs.find((x) => x.title === t);
    if (!tab) throw new Error(`no tab ${t}`);
    return tab;
  };
  /** The split's layout with titles for ids and rounded sizes. */
  function shape(node: PaneNode): unknown {
    if (node.type === 'leaf') return title(node.id);
    return {
      [node.direction]: node.children.map(shape),
      sizes: node.sizes.map((x) => Math.round(x * 100) / 100),
    };
  }

  /** a | (b over c), with uneven sizes, in split `w` between tabs `x` and `y`. */
  function threePanes() {
    const s = useApp.getState();
    s.openTab(term('x'));
    s.openTab(term('a'));
    s.openTab(term('y'));
    s.splitPane('a', 'right', term('b'), 'w');
    s.splitPane('b', 'bottom', term('c'), 'unused');
    s.setLayout('w', {
      type: 'split',
      direction: 'row',
      sizes: [0.3, 0.7],
      children: [
        leaf('a'),
        { type: 'split', direction: 'column', sizes: [0.6, 0.4], children: [leaf('b'), leaf('c')] },
      ],
    });
    s.renameTab('w', 'Deploy');
    return shape(workspace().layout);
  }

  it('puts a closed pane back into its split, at its place and size, focused', () => {
    const before = threePanes();
    const s = useApp.getState();
    s.focusPane('w', 'a');
    s.closePane('w', 'b');
    expect(shape(workspace().layout)).toEqual({ row: ['a', 'c'], sizes: [0.3, 0.7] });
    s.activate('x');
    expect(s.reopenClosed()).toBe(true);
    const st = useApp.getState();
    expect(shape(workspace().layout)).toEqual(before);
    const back = byTitle('b');
    expect(back).toMatchObject({ kind: 'terminal', workspace: 'w', sessionId: null });
    expect(back.id).not.toBe('b');
    expect(workspace().focused).toBe(back.id);
    expect(st.activeTab).toBe('w');
    expect(st.closedTabs).toEqual([]);
  });

  it('brings back a split that turned into a tab when its other pane closed', () => {
    const s = useApp.getState();
    s.openTab(term('x'));
    s.openTab(term('a'));
    s.openTab(term('y'));
    s.splitPane('a', 'bottom', term('b'), 'w');
    s.resizeFocused('w', 'up', 0.2);
    s.renameTab('w', 'Logs');
    s.closePane('w', 'a');
    expect(visible()).toEqual(['x', 'b', 'y']);
    expect(s.reopenClosed()).toBe(true);
    const ws = workspace();
    expect(visible()).toEqual(['x', ws.id, 'y']);
    expect(ws).toMatchObject({ title: 'Logs', customTitle: true });
    expect(shape(ws.layout)).toEqual({ column: ['a', 'b'], sizes: [0.3, 0.7] });
    expect(ws.focused).toBe(byTitle('a').id);
  });

  it('brings back a whole split with its layout, focus, maximized pane and name', () => {
    const before = threePanes();
    const s = useApp.getState();
    s.focusPane('w', 'c');
    s.toggleZoom('w');
    s.updateTab('w', { broadcast: true });
    s.closeTab('w');
    expect(visible()).toEqual(['x', 'y']);
    expect(useApp.getState().closedTabs.map((c) => c.kind)).toEqual(['split']);
    expect(s.reopenClosed()).toBe(true);
    const ws = workspace();
    expect(visible()).toEqual(['x', ws.id, 'y']);
    expect(shape(ws.layout)).toEqual(before);
    expect(ws).toMatchObject({ title: 'Deploy', customTitle: true, broadcast: false });
    expect(ws.focused).toBe(byTitle('c').id);
    expect(ws.zoomed).toBe(byTitle('c').id);
    expect(useApp.getState().activeTab).toBe(ws.id);
    // Its panes are new connections, inside it.
    for (const t of ['a', 'b', 'c']) {
      expect(byTitle(t)).toMatchObject({ workspace: ws.id, status: 'connecting' });
    }
  });

  it('puts a closed tab back where it was in the tab bar', () => {
    const s = useApp.getState();
    for (const id of ['a', 'b', 'c', 'd']) s.openTab(term(id));
    s.closeTab('b');
    s.reopenClosed();
    expect(visible().map(title)).toEqual(['a', 'b', 'c', 'd']);
    // Closed to the right, then back newest first.
    s.closeToRight('a');
    expect(visible().map(title)).toEqual(['a']);
    s.reopenClosed();
    s.reopenClosed();
    s.reopenClosed();
    expect(visible().map(title)).toEqual(['a', 'b', 'c', 'd']);
    // Its neighbours gone too: the same position.
    const b = byTitle('b').id;
    s.closeTab(b);
    s.closeTab(byTitle('a').id);
    s.closeTab(byTitle('c').id);
    expect(s.reopenClosed(b)).toBe(true);
    expect(visible().map(title)).toEqual(['d', 'b']);
  });

  it('reopens any remembered item, not only the newest', () => {
    const s = useApp.getState();
    for (const id of ['a', 'b', 'c']) s.openTab(term(id));
    s.closeTab('a');
    s.closeTab('b');
    expect(s.reopenClosed('a')).toBe(true);
    expect(useApp.getState().closedTabs.map(closedKey)).toEqual(['b']);
    expect(visible().map(title)).toEqual(['a', 'c']);
    expect(s.reopenClosed('missing')).toBe(false);
  });

  it('remembers the newest closed items only', () => {
    const s = useApp.getState();
    for (let i = 0; i < MAX_CLOSED + 5; i++) {
      s.openTab(term(`t${String(i)}`));
      s.closeTab(`t${String(i)}`);
    }
    const keys = useApp.getState().closedTabs.map(closedKey);
    expect(keys).toHaveLength(MAX_CLOSED);
    expect(keys[0]).toBe('t5');
    expect(keys.at(-1)).toBe(`t${String(MAX_CLOSED + 4)}`);
  });

  it('opens a pane whose split is gone as a tab of its own', () => {
    threePanes();
    const s = useApp.getState();
    s.closePane('w', 'b');
    s.closeTab('w');
    // The pane first (the newest is the split).
    expect(s.reopenClosed('b')).toBe(true);
    expect(byTitle('b')).toMatchObject({ workspace: undefined });
    expect(useApp.getState().activeTab).toBe(byTitle('b').id);
  });

  it('remembers what a pane shows as it closes', () => {
    setCloseRecorder((tab) => (tab.kind === 'terminal' ? { ...tab, cwd: `/live/${tab.id}` } : tab));
    threePanes();
    const s = useApp.getState();
    s.closePane('w', 'c');
    s.reopenClosed();
    expect(byTitle('c')).toMatchObject({ cwd: '/live/c', log: 'c' });
  });

  it('forgets editors without files, also inside a closed split', () => {
    const s = useApp.getState();
    const editor = (id: string) => ({ id, kind: 'editor' as const, title: id, root: null });
    s.openTab(term('t'));
    s.splitPane('t', 'right', editor('e'), 'w');
    s.splitPane('e', 'bottom', editor('f'), 'unused');
    s.closeTab('w');
    rememberEditorFiles('e', [], -1);
    rememberEditorFiles('f', [{ source: { type: 'local' }, path: '/f' }], 0);
    const [item] = useApp.getState().closedTabs;
    expect(item?.kind === 'split' && item.panes.map((p) => p.id)).toEqual(['t', 'f']);
    expect(item?.kind === 'split' && item.split.panes).toEqual(['t', 'f']);
    const opened: string[] = [];
    setEditorReopener((_, closed) => opened.push(...(closed.files ?? []).map((f) => f.path)));
    s.reopenClosed();
    expect(workspace().panes.map(title)).toEqual(['t', 'f']);
    expect(opened).toEqual(['/f']);
    // An editor tab without files is not offered at all.
    s.openTab(editor('g'));
    s.closeTab('g');
    rememberEditorFiles('g', [], -1);
    expect(useApp.getState().closedTabs).toEqual([]);
  });

  it('opens a pane as a tab of its own when its split is full', () => {
    const s = useApp.getState();
    s.openTab(term('p0'));
    for (let i = 1; i < MAX_PANES; i++) {
      s.splitPane(`p${String(i - 1)}`, 'right', term(`p${String(i)}`), 'w');
    }
    s.closePane('w', 'p3');
    s.splitPane('p4', 'right', term('extra'), 'unused');
    expect(workspace().panes).toHaveLength(MAX_PANES);
    s.reopenClosed();
    expect(byTitle('p3')).toMatchObject({ workspace: undefined });
  });

  it('resumes the program a closed tab or pane registered, and only there', () => {
    const vim = { argv: ['vim', 'notes.md'], cwd: '/home/me', first: false };
    const s = useApp.getState();
    s.openTab(term('x'));
    s.openTab(term('a', { resume: vim }));
    s.splitPane('a', 'right', term('b', { resume: { ...vim, argv: ['htop'] } }), 'w');
    // A split or a duplicate is a new shell: it does not run the program again.
    expect(clone('a', 'a2').resumePending).toBeUndefined();
    expect(clone('a', 'a2').resume).toBeUndefined();
    s.closePane('w', 'b');
    expect(s.reopenClosed()).toBe(true);
    expect(byTitle('b')).toMatchObject({
      workspace: workspace().id,
      resumePending: { argv: ['htop'], cwd: '/home/me', first: false },
    });
    expect(byTitle('b')).not.toHaveProperty('resume');
    s.closeTab(workspace().id);
    expect(s.reopenClosed()).toBe(true);
    expect(byTitle('a')).toMatchObject({ resumePending: vim });
    expect(byTitle('b')).toMatchObject({ resumePending: { argv: ['htop'] } });
    // A terminal that closed before its program ran again still runs it once it is back.
    s.closeTab('x');
    s.openTab(term('p', { resumePending: vim }));
    s.closeTab('p');
    expect(s.reopenClosed()).toBe(true);
    expect(byTitle('p')).toMatchObject({ resumePending: vim });
    // Nothing (or something that is not a program) registered: nothing to resume.
    s.openTab(term('q', { resume: { argv: ['-c', 'rm'] } as never }));
    s.closeTab('q');
    expect(s.reopenClosed()).toBe(true);
    expect(byTitle('q')).not.toHaveProperty('resumePending');
  });

  it('starts new shells for copies of a background terminal and for closed ones', () => {
    const hosted = '0123456789abcdef0123456789abcdef';
    const s = useApp.getState();
    s.openTab(term('h', { hosted }));
    // A duplicate or a split would take the terminal away from its tab.
    expect(clone('h', 'h2')).not.toHaveProperty('hosted');
    // Closing the tab ended it: reopened, the tab starts a shell of its own.
    s.closeTab('h');
    expect(s.reopenClosed()).toBe(true);
    expect(byTitle('h')).not.toHaveProperty('hosted');
  });

  it('forgets everything when the tabs are cleared', () => {
    threePanes();
    useApp.getState().closePane('w', 'b');
    clearTabs();
    expect(useApp.getState().closedTabs).toEqual([]);
    expect(useApp.getState().reopenClosed()).toBe(false);
  });
});
