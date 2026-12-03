// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it } from 'vitest';

import { useExplorer } from './store';

describe('explorer store', () => {
  beforeEach(() =>
    useExplorer.setState({
      open: false,
      view: 'git',
      focusNonce: 0,
      focusSearch: false,
      query: '',
    }),
  );

  it('opens the files view with the keyboard in the search field for find in files', () => {
    useExplorer.getState().setQuery('needle');
    useExplorer.getState().findInFiles();
    const s = useExplorer.getState();
    expect(s).toMatchObject({ open: true, view: 'files', focusNonce: 1, focusSearch: true });
    // The query stays, to be found again.
    expect(s.query).toBe('needle');
  });

  it('gives the keyboard to the view again when a view is shown from a shortcut', () => {
    useExplorer.getState().findInFiles();
    useExplorer.getState().show('problems', true);
    expect(useExplorer.getState()).toMatchObject({ focusNonce: 2, focusSearch: false });
    useExplorer.getState().show('files');
    expect(useExplorer.getState()).toMatchObject({ focusNonce: 2, view: 'files' });
  });

  it('migrates the former search view to the files view', () => {
    const migrate = useExplorer.persist.getOptions().migrate;
    expect(migrate?.({ open: true, width: 300, view: 'search' }, 2)).toMatchObject({
      open: true,
      width: 300,
      view: 'files',
    });
    expect(migrate?.({ view: 'git' }, 2)).toMatchObject({ view: 'git' });
  });

  it('keeps the search query out of what is saved', () => {
    useExplorer.getState().setQuery('secret');
    const saved = useExplorer.persist.getOptions().partialize?.(useExplorer.getState());
    expect(saved).not.toHaveProperty('query');
  });
});

describe('useExplorer persistence', () => {
  it('drops the hidden files toggle of version 2 (now a setting)', () => {
    const migrate = useExplorer.persist.getOptions().migrate;
    const state = migrate?.({ open: true, width: 320, view: 'git', showHidden: false }, 2);
    expect(state).toEqual({ open: true, width: 320, view: 'git' });
    expect(
      useExplorer.persist.getOptions().partialize?.(useExplorer.getState()),
    ).not.toHaveProperty('showHidden');
  });
});
