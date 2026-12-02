// SPDX-License-Identifier: GPL-3.0-or-later
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { VAULT_TAB, useApp, type EditorTab, type Tab, type TerminalTab } from '@/stores/app';

import { newWorkspace } from '../workspaces/paneOps';
import { gridLayout, leaf } from '../workspaces/paneTree';
import { docToPane, docToSplit, docToTab } from './docMoves';
import { watchEditorTabs } from './lifecycle';
import { ensurePane, paneState, removeFromPane, resetEditor, showDoc } from './store';

function term(id: string): TerminalTab {
  return {
    id,
    kind: 'terminal',
    title: id,
    hostId: null,
    protocol: 'local',
    sessionId: null,
    status: 'connected',
    unread: false,
  };
}

/** Editor pane `id` showing documents `docs` (the last one active). */
function editor(id: string, docs: string[]): EditorTab {
  ensurePane(id, null);
  for (const d of docs) showDoc(id, d, false);
  return { id, kind: 'editor', title: id, root: null };
}

/** Split `w` of `panes`, active. */
function split(panes: (TerminalTab | EditorTab)[]): void {
  const ws = newWorkspace('w', 'split', gridLayout(panes.map((p) => p.id)) ?? leaf(''));
  const tabs: Tab[] = [ws, ...panes.map((p) => ({ ...p, workspace: 'w' }))];
  useApp.setState({ tabs, activeTab: 'w' });
}

const kinds = () => useApp.getState().tabs.map((t) => `${t.kind}:${t.id}`);

describe('moving files between editor panes', () => {
  const stop = watchEditorTabs();
  afterAll(stop);
  beforeEach(() => {
    resetEditor();
    useApp.setState({ tabs: [], activeTab: VAULT_TAB, closedTabs: [] });
  });

  it('takes a file onto the tab bar as an editor tab of its own', () => {
    split([term('t'), editor('e', ['a', 'b'])]);
    const id = docToTab('b', 'e', null);
    expect(useApp.getState().activeTab).toBe(id);
    expect(useApp.getState().tabs.at(-1)).toMatchObject({ id, kind: 'editor' });
    expect(paneState(id)?.docs).toEqual(['b']);
    expect(paneState('e')?.docs).toEqual(['a']);
  });

  it('closes the pane a last file leaves, and a split left with one pane collapses', () => {
    split([term('t'), editor('e', ['a'])]);
    docToTab('a', 'e', 'w');
    // The editor pane went; the terminal is a tab of its own again, after the new tab.
    expect(kinds()).toEqual([expect.stringMatching(/^editor:/), 'terminal:t']);
    expect(useApp.getState().tabs[1]).toMatchObject({ id: 't', workspace: undefined });
  });

  it('closes an editor pane whose last file closed', () => {
    split([term('t'), editor('e', ['a', 'b'])]);
    removeFromPane('e', 'a');
    expect(kinds()).toContain('editor:e');
    removeFromPane('e', 'b');
    expect(kinds()).toEqual(['terminal:t']);
    // A full editor tab closes too.
    useApp.setState((s) => ({ tabs: [...s.tabs, editor('full', ['x'])] }));
    removeFromPane('full', 'x');
    expect(kinds()).toEqual(['terminal:t']);
  });

  it('moves a file into another editor pane', () => {
    split([editor('e1', ['a', 'b']), editor('e2', ['c'])]);
    expect(docToPane('a', 'e1', 'e2', 'c')).toBe('e2');
    expect(paneState('e2')).toMatchObject({ docs: ['a', 'c'], active: 'a' });
    expect(paneState('e1')?.docs).toEqual(['b']);
    const ws = useApp.getState().tabs.find((t) => t.id === 'w');
    expect(ws?.kind === 'workspace' ? ws.focused : null).toBe('e2');
  });

  it('puts a file in a new editor pane on the edge of a pane', () => {
    split([term('t'), editor('e', ['a', 'b'])]);
    const id = docToSplit('a', 'e', 'w', 't', 'bottom');
    expect(id).not.toBeNull();
    const ws = useApp.getState().tabs.find((t) => t.id === 'w');
    expect(ws?.kind === 'workspace' ? ws.panes : []).toEqual(['t', id, 'e']);
    expect(paneState(id ?? '')?.docs).toEqual(['a']);
    expect(paneState('e')?.docs).toEqual(['b']);
    // A plain tab becomes a split.
    useApp.setState((s) => ({ tabs: [...s.tabs, term('alone')], activeTab: 'alone' }));
    const other = docToSplit('b', 'e', 'alone', 'alone', 'right');
    const made = useApp.getState().tabs.find((t) => t.id === other);
    expect(made?.kind === 'editor' ? made.workspace : undefined).toBeTruthy();
  });

  it("does not split a pane's only file off next to itself", () => {
    split([term('t'), editor('e', ['a'])]);
    const before = useApp.getState().tabs;
    expect(docToSplit('a', 'e', 'w', 'e', 'right')).toBeNull();
    expect(useApp.getState().tabs).toEqual(before);
    expect(paneState('e')?.docs).toEqual(['a']);
  });
});
