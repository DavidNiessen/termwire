// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { EditorTab, ExplorerTab, FileRef, Tab, TerminalTab } from '@/stores/app';

import { newWorkspace } from '../workspaces/paneOps';
import { MAX_PANES, gridLayout, leaf } from '../workspaces/paneTree';
import { contextPane, holds, openTarget } from './openTarget';

const local = { type: 'local' as const };
const at = (path: string): FileRef => ({ source: local, path });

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
const files = (id: string): ExplorerTab => ({
  id,
  kind: 'explorer',
  title: id,
  place: { kind: 'local', path: '/p' },
});
const editor = (id: string, root: FileRef | null = null): EditorTab => ({
  id,
  kind: 'editor',
  title: id,
  root,
});

/** Split `w` of `panes` (focused: `focused`). */
function split(panes: (TerminalTab | ExplorerTab | EditorTab)[], focused?: string): Tab[] {
  const ws = newWorkspace('w', 'split', gridLayout(panes.map((p) => p.id)) ?? leaf(''), focused);
  return [ws, ...panes.map((p) => ({ ...p, workspace: 'w' }))];
}

const none = () => null;
const file = at('/p/src/app.ts');

describe('where a file opens', () => {
  it('opens in the editor pane asked for', () => {
    const tabs = [term('t'), editor('e')];
    expect(openTarget(tabs, 't', file, { tabId: 'e' }, none)).toEqual({ kind: 'pane', id: 'e' });
  });

  it('opens in the editor pane you are in', () => {
    const tabs = [editor('e')];
    expect(openTarget(tabs, 'e', file, {}, none)).toEqual({ kind: 'pane', id: 'e' });
    // A split's focused editor pane.
    const ws = split([term('t'), editor('e2')], 'e2');
    expect(openTarget(ws, 'w', file, {}, none)).toEqual({ kind: 'pane', id: 'e2' });
  });

  it("opens in the split's editor pane from a terminal or file explorer of the split", () => {
    const tabs = split([term('t'), files('f'), editor('e1'), editor('e2')], 't');
    // The one the split opens files in (the editor pane focused last).
    expect(openTarget(tabs, 'w', file, {}, () => 'e2')).toEqual({ kind: 'pane', id: 'e2' });
    expect(openTarget(tabs, 'w', file, { near: 'f' }, () => 'e1')).toEqual({
      kind: 'pane',
      id: 'e1',
    });
  });

  it('splits a terminal or file explorer without an editor to the right', () => {
    expect(openTarget([term('t')], 't', file, {}, none)).toEqual({ kind: 'split', nextTo: 't' });
    expect(openTarget([files('f')], 'f', file, {}, none)).toEqual({ kind: 'split', nextTo: 'f' });
    // In a split: beside the pane it came from (`near`), else the focused one.
    const tabs = split([term('t1'), term('t2')], 't1');
    expect(openTarget(tabs, 'w', file, {}, none)).toEqual({ kind: 'split', nextTo: 't1' });
    expect(openTarget(tabs, 'w', file, { near: 't2' }, none)).toEqual({
      kind: 'split',
      nextTo: 't2',
    });
    // `near` wins over the active tab (a terminal in a tab in the background).
    const two = [term('a'), term('b')];
    expect(openTarget(two, 'a', file, { near: 'b' }, none)).toEqual({ kind: 'split', nextTo: 'b' });
  });

  it('opens an editor tab of its own when a split is full', () => {
    const many = Array.from({ length: MAX_PANES }, (_, i) => term(`t${String(i)}`));
    const tabs = split(many, 't0');
    expect(openTarget(tabs, 'w', file, {}, none)).toEqual({ kind: 'tab', id: null });
  });

  it('opens an editor tab elsewhere: the one whose folder holds the file, else a new one', () => {
    const tabs: Tab[] = [
      editor('outer', at('/p')),
      editor('inner', at('/p/src')),
      editor('other', at('/q')),
      ...split([term('t'), editor('pane', at('/p/src'))]),
    ];
    // The Home tab: no terminal or editor to open beside.
    expect(openTarget(tabs, 'vault', file, {}, none)).toEqual({ kind: 'tab', id: 'inner' });
    expect(openTarget(tabs, 'vault', at('/elsewhere/x'), {}, none)).toEqual({
      kind: 'tab',
      id: null,
    });
    // A document without a file: a new tab.
    expect(openTarget(tabs, 'vault', null, {}, none)).toEqual({ kind: 'tab', id: null });
  });

  it('finds the pane a request comes from', () => {
    const tabs = split([term('t'), editor('e')], 'e');
    expect(contextPane(tabs, 'w')?.id).toBe('e');
    expect(contextPane(tabs, 'vault', 't')?.id).toBe('t');
    expect(contextPane(tabs, 'vault', 'w')?.id).toBe('e');
    expect(contextPane(tabs, 'vault')).toBeNull();
  });

  it('knows which folders hold a file', () => {
    expect(holds(at('/p'), file)).toBe(true);
    expect(holds(at('/p/src/app.ts'), file)).toBe(true);
    expect(holds(at('/q'), file)).toBe(false);
    expect(holds({ source: { type: 'remote', hostId: 'h' }, path: '/p' }, file)).toBe(false);
    expect(holds(null, file)).toBe(false);
  });
});
