// SPDX-License-Identifier: GPL-3.0-or-later
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useApp, type ExplorerTab } from '@/stores/app';

import { focusPaneSoon } from './paneFocus';
import { newWorkspace } from './paneOps';
import { gridLayout, leaf } from './paneTree';

function files(id: string): ExplorerTab {
  return { id, kind: 'explorer', title: id, place: { kind: 'local', path: null }, workspace: 'w' };
}

/** The file list of explorer pane `id`, as the split shows it. */
function list(id: string): HTMLElement {
  const pane = document.createElement('div');
  pane.dataset.explorerPane = id;
  const el = document.createElement('div');
  el.setAttribute('role', 'listbox');
  el.tabIndex = 0;
  pane.append(el);
  document.body.append(pane);
  return el;
}

describe('focusing a pane a moment later', () => {
  let a: HTMLElement;
  let b: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    // Pane b, right of a, was just split off and is the focused one.
    const ws = { ...newWorkspace('w', 'Files', gridLayout(['a', 'b']) ?? leaf('')), focused: 'b' };
    useApp.setState({ tabs: [ws, files('a'), files('b')], activeTab: 'w' });
    a = list('a');
    b = list('b');
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it('gives the pane the keyboard', () => {
    focusPaneSoon('b', 50);
    vi.advanceTimersByTime(50);
    expect(document.activeElement).toBe(b);
  });

  it('leaves it where a pane key moved it meanwhile', () => {
    focusPaneSoon('b', 50);
    // Alt+← before the split's focus came.
    expect(useApp.getState().focusDirection('w', 'left')).toBe(true);
    a.focus();
    vi.advanceTimersByTime(50);
    expect(document.activeElement).toBe(a);
    expect(useApp.getState().tabs.find((t) => t.id === 'w')).toMatchObject({ focused: 'a' });
  });

  it('leaves it in another tab the user went to', () => {
    focusPaneSoon('b');
    useApp.setState({ activeTab: 'other' });
    vi.runAllTimers();
    expect(document.activeElement).toBe(document.body);
  });
});
