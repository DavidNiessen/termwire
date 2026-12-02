// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it } from 'vitest';

import { useApp } from '@/stores/app';

import { ensureDoc } from './documents';
import { openEditorTab } from './open';
import { restoreFiles, snapshotFiles } from './restore';
import { resetEditor, showDoc, splitGroup, useEditor } from './store';

const local = { type: 'local' as const };

describe('restoring editor tabs', () => {
  beforeEach(() => {
    resetEditor();
    useApp.setState({ tabs: [], activeTab: 'vault' });
  });

  it('round-trips folders, groups and the active files, leaving sessions out', () => {
    const id = openEditorTab({ source: local, path: '/p' });
    const a = ensureDoc({ source: local, path: '/p/a.ts' }, undefined, true);
    const b = ensureDoc({ source: local, path: '/p/b.ts' }, undefined, true);
    const s = ensureDoc(
      { source: { type: 'session', sessionId: 'x' }, path: '/tmp/s.txt' },
      undefined,
      true,
    );
    showDoc(id, a, false);
    showDoc(id, s, false);
    showDoc(id, b, false);
    splitGroup(id);
    const snap = snapshotFiles();
    expect(snap.tabs).toHaveLength(1);
    expect(snap.tabs[0]?.groups.map((g) => g.map((r) => r.path))).toEqual([
      ['/p/a.ts', '/p/b.ts'],
      ['/p/b.ts'],
    ]);
    expect(snap.tabs[0]?.active).toEqual([1, 0]);

    resetEditor();
    useApp.setState({ tabs: [], activeTab: 'vault' });
    restoreFiles(snap);
    const tab = useApp.getState().tabs[0];
    expect(tab?.kind).toBe('editor');
    const w = tab ? useEditor.getState().workspaces[tab.id] : undefined;
    expect(w?.groups).toHaveLength(2);
    expect(w?.groups[0]?.active).toBe(b);
    // Restored files wait to be read until they are shown.
    expect(useEditor.getState().docs[a]?.state).toBe('loading');
    expect(useApp.getState().activeTab).toBe('vault');
  });
});
